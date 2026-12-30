import { Router } from 'express';
import type { Request, Response } from 'express';

import {
  VOICE_ASR_DICTIONARY_MAX_LENGTH,
  VOICE_TTS_PROVIDERS,
  normalizeVoiceSettings,
  parseHeaderObject,
  validateVoiceSettingsInput,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import {
  VOICE_PROVIDER_TIMEOUTS,
  buildWav,
  createVoiceProviders,
  requestBuffer,
  type ILlmMessage,
  type TVoiceProvidersFactory,
} from './providers.ts';
import { getLocalVoiceRuntime, type ILocalVoiceRuntime } from './localRuntime.ts';
import { renderVoicePromptContext } from './context.ts';
import type { IHaEntity } from './mapping.ts';
import type { IMcpDeps } from './mcp.ts';
import type { IVoiceSettingsFacade } from './settings.ts';

export interface IVoiceLabRouterOptions {
  settings: IVoiceSettingsFacade;
  providers?: TVoiceProvidersFactory;
  localVoice?: ILocalVoiceRuntime;
  deps?: IMcpDeps;
}

const MAX_TEXT_LENGTH = 4000;
const MAX_PCM_BYTES = 10 * 1024 * 1024;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 48000;
const DEFAULT_ASR_SAMPLE_RATE = 16000;
const MAX_ERROR_LENGTH = 500;
const MAX_LLM_CHAT_MESSAGES = 20;
const MAX_LLM_CHAT_CONTENT_LENGTH = 20000;
const TTS_PROVIDERS = new Set<string>(VOICE_TTS_PROVIDERS);
const ASR_PROVIDERS = new Set(['sherpa', 'openai']);
const LLM_PROVIDERS = new Set(['openai', 'ollama']);
const LLM_CHAT_CONTEXT_INSTRUCTION =
  'Используй точные имена и зоны из списка и актуальные показания датчиков для ответа.';

interface ITtsLabRequest {
  text: string;
  overrides: Record<string, unknown>;
}

interface IAsrLabRequest {
  pcm: Buffer;
  sampleRate: number;
  overrides: Record<string, unknown>;
}

interface ILlmChatMessageInput {
  role: 'user' | 'assistant';
  content: string;
}

interface ILlmChatLabRequest {
  messages: ILlmChatMessageInput[];
  llm?: Record<string, unknown>;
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

const parseTtsModelsRequest = (body: unknown): TParseResult<Record<string, unknown>> => {
  if (body === undefined || body === null) return { ok: true, value: {} };
  if (!isRecord(body)) return { ok: false, error: 'JSON object is required' };
  const overrides: Record<string, unknown> = {};
  if (body.provider !== undefined) {
    if (typeof body.provider !== 'string' || !TTS_PROVIDERS.has(body.provider)) {
      return { ok: false, error: `provider must be ${VOICE_TTS_PROVIDERS.join(', ')}` };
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
  return { ok: true, value: overrides };
};

const parseLlmChatRequest = (body: unknown): TParseResult<ILlmChatLabRequest> => {
  if (!isRecord(body)) return { ok: false, error: 'JSON object is required' };
  const rawMessages = body.messages;
  if (!Array.isArray(rawMessages) || !rawMessages.length) {
    return { ok: false, error: 'messages must be a non-empty array' };
  }
  if (rawMessages.length > MAX_LLM_CHAT_MESSAGES) {
    return { ok: false, error: `messages must contain at most ${MAX_LLM_CHAT_MESSAGES} entries` };
  }
  const messages: ILlmChatMessageInput[] = [];
  let totalLength = 0;
  for (let index = 0; index < rawMessages.length; index += 1) {
    const entry = rawMessages[index];
    if (!isRecord(entry)) return { ok: false, error: `messages[${index}] must be an object` };
    if (entry.role !== 'user' && entry.role !== 'assistant') {
      return { ok: false, error: `messages[${index}].role must be user or assistant` };
    }
    if (typeof entry.content !== 'string' || !entry.content.trim()) {
      return { ok: false, error: `messages[${index}].content must be a non-empty string` };
    }
    totalLength += entry.content.length;
    if (totalLength > MAX_LLM_CHAT_CONTENT_LENGTH) {
      return { ok: false, error: `messages content must be at most ${MAX_LLM_CHAT_CONTENT_LENGTH} characters` };
    }
    messages.push({ role: entry.role, content: entry.content });
  }
  if (messages[messages.length - 1].role !== 'user') {
    return { ok: false, error: 'last message must have role user' };
  }
  let llm: Record<string, unknown> | undefined;
  if (body.llm !== undefined) {
    if (!isRecord(body.llm)) return { ok: false, error: 'llm must be an object' };
    const validationError = validateVoiceSettingsInput({ llm: body.llm });
    if (validationError) return { ok: false, error: validationError };
    llm = body.llm;
  }
  return { ok: true, value: { messages, llm } };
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
  const rawStatus = typeof error === 'object' && error !== null && 'status' in error
    ? (error as { status?: unknown }).status
    : undefined;
  const status = typeof rawStatus === 'number' && rawStatus >= 400 && rawStatus <= 599
    ? rawStatus
    : /timed out/i.test(message)
      ? 504
      : 502;
  response.status(status).json({ error: message });
};

const ttsSettings = (base: IVoiceSettings, overrides: Record<string, unknown>) =>
  normalizeVoiceSettings({ tts: overrides }, base).tts;

const asrSettings = (base: IVoiceSettings, overrides: Record<string, unknown>) =>
  normalizeVoiceSettings({ asr: overrides }, base).asr;

export const createVoiceLabRouter = ({
  settings,
  providers,
  localVoice,
  deps,
}: IVoiceLabRouterOptions) => {
  const router = Router();
  const resolveProviders: TVoiceProvidersFactory = current => (
    providers ? providers(current) : createVoiceProviders(current, localVoice ? { localVoice } : {})
  );

  const buildChatSystemPrompt = async (basePrompt: string): Promise<string> => {
    if (typeof deps?.loadEntities !== 'function') return basePrompt;
    let entities: IHaEntity[];
    try {
      const loaded = await deps.loadEntities();
      entities = Array.isArray(loaded) ? loaded : [];
    } catch {
      return basePrompt;
    }
    if (!entities.length) return basePrompt;
    const { devices, states } = renderVoicePromptContext(entities);
    const parts: string[] = [];
    if (basePrompt) parts.push(basePrompt);
    let hasContext = false;
    if (devices) {
      parts.push(`Устройства (имя | зона):\n${devices}`);
      hasContext = true;
    }
    if (states) {
      parts.push(`Актуальные показания датчиков: ${states}`);
      hasContext = true;
    }
    if (!hasContext) return basePrompt;
    parts.push(LLM_CHAT_CONTEXT_INSTRUCTION);
    return parts.join('\n\n');
  };

  router.post('/tts', async (request: Request, response: Response) => {
    const parsed = parseTtsRequest(request.body);
    if (!parsed.ok) {
      response.status(400).json({ error: parsed.error });
      return;
    }
    const base = settings.get();
    const effective = ttsSettings(base, parsed.value.overrides);
    const needsUrl = effective.provider === 'openai';
    if ((needsUrl && !effective.url) || !effective.model || !effective.voice) {
      response.status(400).json({
        error: needsUrl
          ? 'tts url, model and voice must not be empty'
          : 'tts model and voice must not be empty',
      });
      return;
    }
    try {
      const factory = resolveProviders({ ...base, tts: effective });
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

  router.post('/tts/models', async (request: Request, response: Response) => {
    const parsed = parseTtsModelsRequest(request.body);
    if (!parsed.ok) {
      response.status(400).json({ error: parsed.error });
      return;
    }
    const base = settings.get();
    const effective = ttsSettings(base, parsed.value);
    if (effective.provider !== 'openai') {
      response.status(400).json({ error: 'provider must be openai' });
      return;
    }
    if (!effective.url) {
      response.status(400).json({ error: 'tts url must not be empty' });
      return;
    }
    try {
      const baseUrl = effective.url.trim().replace(/\/+$/, '');
      const headers: Record<string, string> = {};
      if (effective.apiKey.trim()) headers.Authorization = `Bearer ${effective.apiKey.trim()}`;
      const result = await requestBuffer(
        `${baseUrl}/models`,
        { method: 'GET', headers },
        VOICE_PROVIDER_TIMEOUTS.health,
      );
      const body = parseJsonResponse(result, 'TTS models');
      const data = Array.isArray(body.data) ? body.data : [];
      response.json({
        models: data
          .map(item => (isRecord(item) && typeof item.id === 'string' ? item.id.trim() : ''))
          .filter(Boolean),
      });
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
    if (effective.provider === 'openai' && !effective.url) {
      response.status(400).json({ error: 'asr url must not be empty' });
      return;
    }
    try {
      if (effective.provider === 'sherpa') {
        const runtime = localVoice ?? getLocalVoiceRuntime();
        const status = await runtime.health({ kind: 'asr' });
        response.json({
          models: (status.asrModels ?? [])
            .map(item => item.trim())
            .filter(Boolean),
        });
        return;
      }
      if (effective.provider === 'openai') {
        const baseUrl = effective.url.trim().replace(/\/+$/, '');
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

  router.post('/llm/chat', async (request: Request, response: Response) => {
    const parsed = parseLlmChatRequest(request.body);
    if (!parsed.ok) {
      response.status(400).json({ error: parsed.error });
      return;
    }
    const base = settings.get();
    const rawLlm = parsed.value.llm;
    const effective = normalizeVoiceSettings(rawLlm ? { llm: rawLlm } : {}, base).llm;
    if (!effective.url.trim()) {
      response.status(400).json({ error: 'llm url must not be empty' });
      return;
    }
    if (!effective.model.trim()) {
      response.status(400).json({ error: 'llm model must not be empty' });
      return;
    }
    const messages: ILlmMessage[] = [];
    const systemPrompt = await buildChatSystemPrompt(effective.systemPrompt.trim());
    if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
    for (const message of parsed.value.messages) messages.push(message);
    try {
      const factory = resolveProviders({ ...base, llm: effective });
      const result = await factory.llm.chat(messages, [], undefined);
      response.json({ content: typeof result.content === 'string' ? result.content : '' });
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
      const factory = resolveProviders({ ...base, llm: effective });
      if (!factory.llm.listModels) {
        response.status(502).json({ error: 'Provider does not support model listing' });
        return;
      }
      const loadedModelsPromise = (async (): Promise<unknown> => {
        try {
          return await factory.llm.listLoadedModels?.();
        } catch {
          return [];
        }
      })();
      const [models, loadedModels] = await Promise.all([
        factory.llm.listModels(),
        loadedModelsPromise,
      ]);
      const loaded = Array.isArray(loadedModels)
        ? loadedModels.filter((item): item is string => typeof item === 'string')
        : [];
      response.json({
        models: Array.isArray(models)
          ? models.filter((item): item is string => typeof item === 'string')
          : [],
        loaded,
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
    const needsUrl = effective.provider === 'openai';
    if ((needsUrl && !effective.url) || !effective.model) {
      response.status(400).json({
        error: needsUrl ? 'asr url and model must not be empty' : 'asr model must not be empty',
      });
      return;
    }
    try {
      const factory = resolveProviders({ ...base, asr: effective });
      const text = await factory.asr.transcribe(parsed.value.pcm, parsed.value.sampleRate);
      response.json({ text: typeof text === 'string' ? text : '' });
    } catch (error) {
      sendProviderError(response, error);
    }
  });

  return router;
};
