import { Router } from 'express';
import type { Request, Response } from 'express';

import {
  VOICE_ASR_DICTIONARY_MAX_LENGTH,
  VOICE_TTS_PROVIDERS,
  normalizeVoiceSettings,
  parseHeaderObject,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import {
  VOICE_PROVIDER_TIMEOUTS,
  buildWav,
  createVoiceProviders,
  requestBuffer,
  type TVoiceProvidersFactory,
} from './providers.ts';
import type { IVoiceSettingsFacade } from './settings.ts';

export interface IVoiceLabRouterOptions {
  settings: IVoiceSettingsFacade;
  providers?: TVoiceProvidersFactory;
}

const MAX_TEXT_LENGTH = 4000;
const MAX_PCM_BYTES = 10 * 1024 * 1024;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 48000;
const DEFAULT_ASR_SAMPLE_RATE = 16000;
const MAX_ERROR_LENGTH = 500;
const TTS_PROVIDERS = new Set<string>(VOICE_TTS_PROVIDERS);
const ASR_PROVIDERS = new Set(['sherpa', 'openai']);
const LLM_PROVIDERS = new Set(['openai', 'ollama']);

interface ITtsLabRequest {
  text: string;
  overrides: Record<string, unknown>;
}

interface IAsrLabRequest {
  pcm: Buffer;
  sampleRate: number;
  overrides: Record<string, unknown>;
}

type TParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseOptionalNonEmptyString = (
  body: Record<string, unknown>,
  key: string,
): { ok: true; value?: string } | { ok: false; error: string } => {
  const value = body[key];
  if (value === undefined) return { ok: true };
  if (typeof value !== 'string' || !value.trim()) {
    return { ok: false, error: `${key} must be a non-empty string` };
  }
  return { ok: true, value: value.trim() };
};

const readOptionalDictionary = (
  body: Record<string, unknown>,
  overrides: Record<string, unknown>,
): { ok: true } | { ok: false; error: string } => {
  for (const key of ['customWords', 'replacements'] as const) {
    const value = body[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') return { ok: false, error: `${key} must be a string` };
    if (value.length > VOICE_ASR_DICTIONARY_MAX_LENGTH) {
      return { ok: false, error: `${key} must be at most ${VOICE_ASR_DICTIONARY_MAX_LENGTH} characters` };
    }
    overrides[key] = value;
  }
  return { ok: true };
};

const readOptionalApiKey = (body: Record<string, unknown>, overrides: Record<string, unknown>): string | null => {
  const value = body.apiKey;
  if (value === undefined) return null;
  if (typeof value !== 'string') return 'apiKey must be a string';
  const trimmed = value.trim();
  if (trimmed) overrides.apiKey = trimmed;
  return null;
};

const parseTtsRequest = (body: unknown): TParseResult<ITtsLabRequest> => {
  if (!isRecord(body)) return { ok: false, error: 'JSON object is required' };
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) return { ok: false, error: 'text is required' };
  if (text.length > MAX_TEXT_LENGTH) {
    return { ok: false, error: `text must be at most ${MAX_TEXT_LENGTH} characters` };
  }
  const overrides: Record<string, unknown> = {};
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !TTS_PROVIDERS.has(body.provider)) {
      return { ok: false, error: `provider must be ${VOICE_TTS_PROVIDERS.join(', ')}` };
    }
    overrides.provider = body.provider;
  }
  for (const key of ['url', 'model', 'voice']) {
    const parsed = parseOptionalNonEmptyString(body, key);
    if (!parsed.ok) return parsed;
    if (parsed.value !== undefined) overrides[key] = parsed.value;
  }
  const apiKeyError = readOptionalApiKey(body, overrides);
  if (apiKeyError) return { ok: false, error: apiKeyError };
  if (body.sampleRate !== undefined) {
    if (
      typeof body.sampleRate !== 'number'
      || !Number.isFinite(body.sampleRate)
      || body.sampleRate < MIN_SAMPLE_RATE
      || body.sampleRate > MAX_SAMPLE_RATE
    ) {
      return { ok: false, error: `sampleRate must be a number ${MIN_SAMPLE_RATE}..${MAX_SAMPLE_RATE}` };
    }
    overrides.sampleRate = body.sampleRate;
  }
  return { ok: true, value: { text, overrides } };
};

const parseAsrRequest = (body: unknown): TParseResult<IAsrLabRequest> => {
  if (!isRecord(body)) return { ok: false, error: 'JSON object is required' };
  const rawBase64 = typeof body.pcmBase64 === 'string' ? body.pcmBase64.trim() : '';
  if (!rawBase64) return { ok: false, error: 'pcmBase64 is required' };
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(rawBase64) || rawBase64.length % 4 === 1) {
    return { ok: false, error: 'pcmBase64 is not valid base64' };
  }
  const pcm = Buffer.from(rawBase64, 'base64');
  if (!pcm.length) return { ok: false, error: 'pcmBase64 is empty' };
  if (pcm.length % 2 !== 0) return { ok: false, error: 'pcm must be 16-bit PCM (even byte length)' };
  if (pcm.length > MAX_PCM_BYTES) return { ok: false, error: 'pcm is too large (max 10 MB)' };

  let sampleRate = DEFAULT_ASR_SAMPLE_RATE;
  if (body.sampleRate !== undefined) {
    if (
      typeof body.sampleRate !== 'number'
      || !Number.isFinite(body.sampleRate)
      || body.sampleRate < MIN_SAMPLE_RATE
      || body.sampleRate > MAX_SAMPLE_RATE
    ) {
      return { ok: false, error: `sampleRate must be a number ${MIN_SAMPLE_RATE}..${MAX_SAMPLE_RATE}` };
    }
    sampleRate = Math.round(body.sampleRate);
  }

  const overrides: Record<string, unknown> = {};
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !ASR_PROVIDERS.has(body.provider)) {
      return { ok: false, error: 'provider must be sherpa or openai' };
    }
    overrides.provider = body.provider;
  }
  for (const key of ['url', 'model']) {
    const parsed = parseOptionalNonEmptyString(body, key);
    if (!parsed.ok) return parsed;
    if (parsed.value !== undefined) overrides[key] = parsed.value;
  }
  if (body.language !== undefined) {
    if (typeof body.language !== 'string') return { ok: false, error: 'language must be a string' };
    const language = body.language.trim();
    if (language.length > 64) return { ok: false, error: 'language is too long' };
    overrides.language = language;
  }
  const apiKeyError = readOptionalApiKey(body, overrides);
  if (apiKeyError) return { ok: false, error: apiKeyError };
  const dictionary = readOptionalDictionary(body, overrides);
  if (!dictionary.ok) return dictionary;
  return { ok: true, value: { pcm, sampleRate, overrides } };
};

const parseAsrModelsRequest = (body: unknown): TParseResult<Record<string, unknown>> => {
  if (body === undefined || body === null) return { ok: true, value: {} };
  if (!isRecord(body)) return { ok: false, error: 'JSON object is required' };
  const overrides: Record<string, unknown> = {};
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !ASR_PROVIDERS.has(body.provider)) {
      return { ok: false, error: 'provider must be sherpa or openai' };
    }
    overrides.provider = body.provider;
  }
  if (body.url !== undefined) {
    if (typeof body.url !== 'string' || !body.url.trim()) {
      return { ok: false, error: 'url must be a non-empty string' };
    }
    overrides.url = body.url.trim();
  }
  if (body.apiKey !== undefined) {
    if (body.apiKey !== null && typeof body.apiKey !== 'string') {
      return { ok: false, error: 'apiKey must be a string' };
    }
    overrides.apiKey = body.apiKey;
  }
  const dictionary = readOptionalDictionary(body, overrides);
  if (!dictionary.ok) return dictionary;
  return { ok: true, value: overrides };
};

const parseLlmModelsRequest = (body: unknown): TParseResult<Record<string, unknown>> => {
  if (body === undefined || body === null) return { ok: true, value: {} };
  if (!isRecord(body)) return { ok: false, error: 'JSON object is required' };
  const overrides: Record<string, unknown> = {};
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !LLM_PROVIDERS.has(body.provider)) {
      return { ok: false, error: 'provider must be openai or ollama' };
    }
    overrides.provider = body.provider;
  }
  if (body.url !== undefined) {
    if (typeof body.url !== 'string' || !body.url.trim()) {
      return { ok: false, error: 'url must be a non-empty string' };
    }
    overrides.url = body.url.trim();
  }
  if (body.model !== undefined) {
    if (typeof body.model !== 'string') return { ok: false, error: 'model must be a string' };
    overrides.model = body.model.trim();
  }
  if (body.apiKey !== undefined) {
    if (body.apiKey !== null && typeof body.apiKey !== 'string') {
      return { ok: false, error: 'apiKey must be a string' };
    }
    overrides.apiKey = body.apiKey;
  }
  if (body.extraHeaders !== undefined) {
    if (typeof body.extraHeaders !== 'string') {
      return { ok: false, error: 'extraHeaders must be a string' };
    }
    const parsedHeaders = parseHeaderObject(body.extraHeaders);
    if (!parsedHeaders.ok) return { ok: false, error: `extraHeaders: ${parsedHeaders.error}` };
    overrides.extraHeaders = body.extraHeaders.trim();
  }
  return { ok: true, value: overrides };
};

const responseBodyText = (body: Buffer): string => {
  const text = body.toString('utf8').trim();
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
};

const parseJsonResponse = (result: { status: number; ok: boolean; body: Buffer }, label: string): Record<string, unknown> => {
  if (!result.ok) {
    const body = responseBodyText(result.body);
    throw new Error(`${label} returned HTTP ${result.status}${body ? `: ${body}` : ''}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.body.toString('utf8'));
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
  if (!isRecord(parsed)) throw new Error(`${label} returned invalid JSON`);
  return parsed;
};

const shortErrorMessage = (error: unknown): string => {
  const raw = error instanceof Error ? error.message : String(error);
  const message = raw.trim() || 'Provider request failed';
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message;
};

const sendProviderError = (response: Response, error: unknown): void => {
  const message = shortErrorMessage(error);
  const status = /timed out/i.test(message) ? 504 : 502;
  response.status(status).json({ error: message });
};

const ttsSettings = (base: IVoiceSettings, overrides: Record<string, unknown>) =>
  normalizeVoiceSettings({ tts: overrides }, base).tts;

const asrSettings = (base: IVoiceSettings, overrides: Record<string, unknown>) =>
  normalizeVoiceSettings({ asr: overrides }, base).asr;

export const createVoiceLabRouter = ({
  settings,
  providers = createVoiceProviders,
}: IVoiceLabRouterOptions) => {
  const router = Router();

  router.post('/tts', async (request: Request, response: Response) => {
    const parsed = parseTtsRequest(request.body);
    if (!parsed.ok) {
      response.status(400).json({ error: parsed.error });
      return;
    }
    const base = settings.get();
    const effective = ttsSettings(base, parsed.value.overrides);
    if (!effective.url || !effective.model || !effective.voice) {
      response.status(400).json({ error: 'tts url, model and voice must not be empty' });
      return;
    }
    try {
      const factory = providers({ ...base, tts: effective });
      const result = await factory.tts.synthesize(parsed.value.text);
      if (!result.pcm.length) {
        response.status(502).json({ error: 'TTS provider returned empty audio' });
        return;
      }
      const sampleRate = Number.isFinite(result.sampleRate) && result.sampleRate > 0
        ? Math.round(result.sampleRate)
        : effective.sampleRate;
      const wav = buildWav(result.pcm, sampleRate);
      response.setHeader('Content-Type', 'audio/wav');
      response.setHeader('Content-Length', String(wav.length));
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Sample-Rate', String(sampleRate));
      response.status(200).end(wav);
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  router.post('/asr/models', async (request: Request, response: Response) => {
    const parsed = parseAsrModelsRequest(request.body);
    if (!parsed.ok) {
      response.status(400).json({ error: parsed.error });
      return;
    }
    const base = settings.get();
    const effective = asrSettings(base, parsed.value);
    if (!effective.url) {
      response.status(400).json({ error: 'asr url must not be empty' });
      return;
    }
    try {
      const baseUrl = effective.url.trim().replace(/\/+$/, '');
      if (effective.provider === 'sherpa') {
        const result = await requestBuffer(
          `${baseUrl}/health`,
          { method: 'GET' },
          VOICE_PROVIDER_TIMEOUTS.health,
        );
        const body = parseJsonResponse(result, 'ASR health');
        const asrInfo = isRecord(body.asr) ? body.asr : {};
        const rawModels = Array.isArray(asrInfo.availableModels)
          ? asrInfo.availableModels
          : Array.isArray(asrInfo.models)
            ? asrInfo.models
            : [];
        response.json({
          models: rawModels
            .filter((item): item is string => typeof item === 'string')
            .map(item => item.trim())
            .filter(Boolean),
        });
        return;
      }
      if (effective.provider === 'openai') {
        const headers: Record<string, string> = {};
        if (effective.apiKey.trim()) headers.Authorization = `Bearer ${effective.apiKey.trim()}`;
        const result = await requestBuffer(
          `${baseUrl}/models`,
          { method: 'GET', headers },
          VOICE_PROVIDER_TIMEOUTS.health,
        );
        const body = parseJsonResponse(result, 'ASR models');
        const data = Array.isArray(body.data) ? body.data : [];
        response.json({
          models: data
            .map(item => (isRecord(item) && typeof item.id === 'string' ? item.id.trim() : ''))
            .filter(Boolean),
        });
        return;
      }
      response.status(400).json({ error: 'provider must be sherpa or openai' });
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  router.post('/llm/models', async (request: Request, response: Response) => {
    const parsed = parseLlmModelsRequest(request.body);
    if (!parsed.ok) {
      response.status(400).json({ error: parsed.error });
      return;
    }
    const base = settings.get();
    const effective = normalizeVoiceSettings({ llm: parsed.value }, base).llm;
    if (!effective.url) {
      response.status(400).json({ error: 'llm url must not be empty' });
      return;
    }
    try {
      const factory = providers({ ...base, llm: effective });
      if (!factory.llm.listModels) {
        response.status(502).json({ error: 'Provider does not support model listing' });
        return;
      }
      const models = await factory.llm.listModels();
      response.json({
        models: Array.isArray(models)
          ? models.filter((item): item is string => typeof item === 'string')
          : [],
      });
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  router.post('/asr', async (request: Request, response: Response) => {
    const parsed = parseAsrRequest(request.body);
    if (!parsed.ok) {
      response.status(400).json({ error: parsed.error });
      return;
    }
    const base = settings.get();
    const effective = asrSettings(base, parsed.value.overrides);
    if (!effective.url || !effective.model) {
      response.status(400).json({ error: 'asr url and model must not be empty' });
      return;
    }
    try {
      const factory = providers({ ...base, asr: effective });
      const text = await factory.asr.transcribe(parsed.value.pcm, parsed.value.sampleRate);
      response.json({ text: typeof text === 'string' ? text : '' });
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  return router;
};
