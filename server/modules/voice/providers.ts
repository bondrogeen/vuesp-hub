import {
  parseHeaderObject,
  parseJsonObject,
  type IVoiceAsrSettings,
  type IVoiceLlmSettings,
  type IVoiceSettings,
  type IVoiceTtsSettings,
} from '@root/shared/voiceSettings.ts';
import { applyVoiceDictionary, buildAsrPrompt } from './dictionary.ts';
import { getLocalVoiceRuntime, type ILocalVoiceRuntime } from './localRuntime.ts';

export interface IProviderHealth {
  ok: boolean;
  message?: string;
}

export interface ITurnCheckResult {
  complete: boolean;
  probability: number;
}

export interface IAsrProvider {
  transcribe(pcm: Buffer, sampleRate: number, signal?: AbortSignal): Promise<string>;
  checkTurn?(pcm: Buffer, sampleRate: number, signal?: AbortSignal): Promise<ITurnCheckResult | null>;
  health?(signal?: AbortSignal): Promise<IProviderHealth>;
}

export interface ITtsResult {
  sampleRate: number;
  pcm: Buffer;
}

export interface ITtsProvider {
  synthesize(text: string, signal?: AbortSignal): Promise<ITtsResult>;
  health?(signal?: AbortSignal): Promise<IProviderHealth>;
}

export interface ILlmToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ILlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content?: string | null;
  tool_calls?: ILlmToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ILlmResponse {
  content: string;
  toolCalls: ILlmToolCall[];
}

export interface ILlmProvider {
  chat(
    messages: ILlmMessage[],
    tools: Array<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<ILlmResponse>;
  health?(signal?: AbortSignal): Promise<IProviderHealth>;
  listModels?(signal?: AbortSignal): Promise<string[]>;
  listLoadedModels?(signal?: AbortSignal): Promise<string[]>;
}

export interface IVoiceProviders {
  asr: IAsrProvider;
  tts: ITtsProvider;
  llm: ILlmProvider;
  health(signal?: AbortSignal): Promise<{ asr: IProviderHealth; tts: IProviderHealth; llm: IProviderHealth }>;
}

export interface IVoiceProvidersOptions {
  localVoice?: ILocalVoiceRuntime;
}

export type TVoiceProvidersFactory = (
  settings: IVoiceSettings,
  options?: IVoiceProvidersOptions,
) => IVoiceProviders;

export const VOICE_PROVIDER_TIMEOUTS = {
  asr: 30_000,
  tts: 30_000,
  llm: 60_000,
  health: 5_000,
  turn: 1_500,
} as const;

const ERROR_BODY_LIMIT = 300;

export interface IBufferedResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  body: Buffer;
}

const normalizeBaseUrl = (url: string): string => url.trim().replace(/\/+$/, '');

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

const errorBodyText = (body: Buffer): string => {
  const text = body.toString('utf8').trim();
  return text.length > ERROR_BODY_LIMIT ? `${text.slice(0, ERROR_BODY_LIMIT)}…` : text;
};

/**
 * Performs an HTTP request with a hard timeout and optional caller signal.
 * The timer covers both the response headers and the complete body read.
 * A timeout is reported as a readable Error; cancellation through the external
 * signal is rethrown as-is so the orchestrator can distinguish user aborts.
 */
export const requestBuffer = async (
  url: string,
  init: RequestInit,
  timeoutMs: number,
  outerSignal?: AbortSignal,
): Promise<IBufferedResponse> => {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onOuterAbort = (): void => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) controller.abort(outerSignal.reason);
    else outerSignal.addEventListener('abort', onOuterAbort, { once: true });
  }
  try {
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: controller.signal });
      const body = Buffer.from(await response.arrayBuffer());
      return {
        status: response.status,
        ok: response.ok,
        headers: response.headers,
        body,
      };
    } catch (error) {
      if (outerSignal?.aborted) throw error;
      if (timedOut) throw new Error(`Provider request timed out after ${timeoutMs}ms`);
      throw new Error(`Provider request failed: ${errorMessage(error)}`);
    }
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
};

const requestJson = async <T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> => {
  const result = await requestBuffer(url, init, timeoutMs, signal);
  if (!result.ok) {
    const body = errorBodyText(result.body);
    throw new Error(`Service returned HTTP ${result.status}${body ? `: ${body}` : ''}`);
  }
  try {
    return JSON.parse(result.body.toString('utf8')) as T;
  } catch (error) {
    throw new Error(`Service returned invalid JSON: ${errorMessage(error)}`);
  }
};

const authHeaders = (apiKey: string): Record<string, string> =>
  apiKey.trim() ? { Authorization: `Bearer ${apiKey.trim()}` } : {};

const TTS_PEAK_LIMIT = 16_000;

/**
 * Peak-limits PCM16LE mono TTS audio to avoid clipping on the device DAC.
 * Samples below the threshold are returned untouched; louder audio is only
 * attenuated (never boosted) and the original buffer is not mutated.
 */
export const limitTtsPcm = (pcm: Buffer): Buffer => {
  if (pcm.length < 2) return pcm;
  const samples = Math.floor(pcm.length / 2);
  let peak = 0;
  for (let index = 0; index < samples; index += 1) {
    const value = pcm.readInt16LE(index * 2);
    const magnitude = value < 0 ? -value : value;
    if (magnitude > peak) peak = magnitude;
  }
  if (peak <= TTS_PEAK_LIMIT) return pcm;
  const scale = TTS_PEAK_LIMIT / peak;
  const output = Buffer.alloc(pcm.length);
  for (let index = 0; index < samples; index += 1) {
    const value = Math.round(pcm.readInt16LE(index * 2) * scale);
    output.writeInt16LE(Math.max(-32_768, Math.min(32_767, value)), index * 2);
  }
  if (pcm.length % 2 === 1) output[pcm.length - 1] = pcm[pcm.length - 1]!;
  return output;
};

export const buildWav = (pcm: Buffer, sampleRate: number): Buffer => {
  const header = Buffer.alloc(44);
  const dataSize = pcm.length;
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcm]);
};

export interface IParsedWav {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  pcm: Buffer;
}

export const parseWav = (data: Buffer): IParsedWav | undefined => {
  if (data.length < 12) return undefined;
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') return undefined;

  let offset = 12;
  let sampleRate = 0;
  let channels = 1;
  let bitsPerSample = 16;
  let audioFormat = 1;
  let dataStart = -1;
  let dataSize = 0;

  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= data.length) {
      audioFormat = data.readUInt16LE(body);
      channels = Math.max(1, data.readUInt16LE(body + 2));
      sampleRate = data.readUInt32LE(body + 4);
      bitsPerSample = data.readUInt16LE(body + 14) || 16;
    } else if (id === 'data') {
      dataStart = body;
      dataSize = Math.min(size, data.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }

  if (dataStart < 0 || sampleRate <= 0) return undefined;
  const raw = data.subarray(dataStart, dataStart + dataSize);
  if (audioFormat === 3 && bitsPerSample === 32) {
    // Float32 WAV is converted straight to mono 16-bit, so report the
    // resulting layout to avoid a second 32-bit interpretation downstream.
    return {
      sampleRate,
      channels: 1,
      bitsPerSample: 16,
      pcm: convertFloat32Pcm(raw, channels),
    };
  }
  return { sampleRate, channels, bitsPerSample, pcm: raw };
};

const convertFloat32Pcm = (raw: Buffer, channels: number): Buffer => {
  const frameCount = Math.floor(raw.length / (4 * channels));
  const output = Buffer.alloc(frameCount * 2);
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      const sample = raw.readFloatLE((frame * channels + channel) * 4);
      sum += Math.max(-1, Math.min(1, sample));
    }
    const value = Math.max(-1, Math.min(1, sum / channels));
    output.writeInt16LE(Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), frame * 2);
  }
  return output;
};

/**
 * Converts PCM of arbitrary channels and bit depth to mono 16-bit LE.
 * Returns raw bytes untouched for already-mono 16-bit input.
 */
export const toMonoPcm16 = (raw: Buffer, channels: number, bitsPerSample: number): Buffer => {
  if (channels === 1 && bitsPerSample === 16) return raw;
  const bytesPerSample = Math.max(1, Math.floor(bitsPerSample / 8));
  const frameSize = bytesPerSample * channels;
  const frameCount = Math.floor(raw.length / frameSize);
  const output = Buffer.alloc(frameCount * 2);

  const readSample = (offset: number): number => {
    if (bitsPerSample === 8) return (raw[offset]! - 128) / 128;
    if (bitsPerSample === 16) return raw.readInt16LE(offset) / 32768;
    if (bitsPerSample === 24) {
      const value = raw.readIntLE(offset, 3);
      return value / 8388608;
    }
    if (bitsPerSample === 32) return raw.readInt32LE(offset) / 2147483648;
    return raw.readInt16LE(offset) / 32768;
  };

  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sum += readSample(frame * frameSize + channel * bytesPerSample);
    }
    const value = Math.max(-1, Math.min(1, sum / channels));
    output.writeInt16LE(Math.round(value < 0 ? value * 0x8000 : value * 0x7fff), frame * 2);
  }
  return output;
};

const decodeWavOrRaw = (
  data: Buffer,
  fallbackSampleRate: number,
): ITtsResult => {
  if (data.length >= 4 && data.toString('ascii', 0, 4) === 'RIFF') {
    const parsed = parseWav(data);
    if (parsed) {
      return {
        sampleRate: parsed.sampleRate,
        pcm: toMonoPcm16(parsed.pcm, parsed.channels, parsed.bitsPerSample),
      };
    }
  }
  return { sampleRate: fallbackSampleRate, pcm: data };
};

const healthFromResponse = async (
  url: string,
  init: RequestInit,
  signal?: AbortSignal,
): Promise<IProviderHealth> => {
  try {
    const result = await requestBuffer(url, init, VOICE_PROVIDER_TIMEOUTS.health, signal);
    if (result.ok) {
      const text = errorBodyText(result.body);
      return { ok: true, ...(text ? { message: text } : {}) };
    }
    const body = errorBodyText(result.body);
    return { ok: false, message: `HTTP ${result.status}${body ? `: ${body}` : ''}` };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
};

const createLocalAsr = (
  settings: IVoiceAsrSettings,
  runtime: ILocalVoiceRuntime,
): IAsrProvider => ({
  transcribe: (pcm, sampleRate, signal) =>
    runtime.transcribe(pcm, sampleRate, settings.language, settings.model, signal),
  health: async signal => {
    try {
      const status = await runtime.health({ kind: 'asr', model: settings.model }, signal);
      if (!status.ok) {
        return { ok: false, message: status.message ?? 'Local ASR runtime is unavailable' };
      }
      if (!status.sherpa) {
        return { ok: false, message: 'sherpa-onnx runtime is not available' };
      }
      if (settings.model && status.modelInstalled === false) {
        return { ok: false, message: `ASR model is not installed: ${settings.model}` };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  },
});

const createOpenAiAsr = (settings: IVoiceAsrSettings): IAsrProvider => {
  const base = normalizeBaseUrl(settings.url);
  return {
    transcribe: async (pcm, sampleRate, signal) => {
      const wav = buildWav(pcm, sampleRate);
      const form = new FormData();
      form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav');
      form.append('model', settings.model);
      const language = settings.language.trim();
      if (language && language.toLowerCase() !== 'auto') form.append('language', language);
      const prompt = buildAsrPrompt(settings.customWords);
      if (prompt) form.append('prompt', prompt);
      const response = await requestJson<{ text?: unknown }>(
        `${base}/audio/transcriptions`,
        {
          method: 'POST',
          headers: authHeaders(settings.apiKey),
          body: form,
        },
        VOICE_PROVIDER_TIMEOUTS.asr,
        signal,
      );
      return typeof response.text === 'string' ? response.text.trim() : '';
    },
    health: signal => healthFromResponse(
      `${base}/models`,
      { method: 'GET', headers: authHeaders(settings.apiKey) },
      signal,
    ),
  };
};

const createLocalTts = (
  settings: IVoiceTtsSettings,
  runtime: ILocalVoiceRuntime,
  engine: 'sherpa' | 'gigaedge',
): ITtsProvider => ({
  synthesize: async (text, signal) => {
    const result = await runtime.synthesize(text, settings.model, settings.voice, 1, signal);
    const sampleRate = Number.isFinite(result.sampleRate) && result.sampleRate > 0
      ? result.sampleRate
      : settings.sampleRate;
    return { sampleRate, pcm: result.pcm };
  },
  health: async signal => {
    try {
      const status = await runtime.health({ kind: 'tts', model: settings.model, voice: settings.voice }, signal);
      if (!status.ok) {
        return { ok: false, message: status.message ?? 'Local TTS runtime is unavailable' };
      }
      if (engine === 'gigaedge') {
        if (status.platform && status.platform !== 'linux-x64') {
          return { ok: false, message: 'GigaEdge TTS is supported only on linux-x64' };
        }
        if (!status.gigaedge) {
          return { ok: false, message: 'GigaEdge engine or model is not installed' };
        }
        return { ok: true };
      }
      if (!status.piperComponent) {
        return { ok: false, message: 'piper-phonemize component is not installed' };
      }
      if (settings.model && status.modelInstalled === false) {
        return { ok: false, message: `TTS model is not installed: ${settings.model}` };
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, message: errorMessage(error) };
    }
  },
});

const createOpenAiTts = (settings: IVoiceTtsSettings): ITtsProvider => {
  const base = normalizeBaseUrl(settings.url);
  return {
    synthesize: async (text, signal) => {
      const result = await requestBuffer(
        `${base}/audio/speech`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...authHeaders(settings.apiKey),
          },
          body: JSON.stringify({
            model: settings.model,
            input: text,
            voice: settings.voice,
            response_format: 'wav',
          }),
        },
        VOICE_PROVIDER_TIMEOUTS.tts,
        signal,
      );
      if (!result.ok) {
        const body = errorBodyText(result.body);
        throw new Error(`TTS service returned HTTP ${result.status}${body ? `: ${body}` : ''}`);
      }
      return decodeWavOrRaw(result.body, settings.sampleRate || 24000);
    },
    health: signal => healthFromResponse(
      `${base}/models`,
      { method: 'GET', headers: authHeaders(settings.apiKey) },
      signal,
    ),
  };
};

let generatedToolCallSequence = 0;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const parseToolCalls = (value: unknown): ILlmToolCall[] => {
  if (!Array.isArray(value)) return [];
  const calls: ILlmToolCall[] = [];
  const usedIds = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== 'object' || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const fn = record.function;
    if (typeof fn !== 'object' || fn === null) continue;
    const fnRecord = fn as Record<string, unknown>;
    if (typeof fnRecord.name !== 'string' || !fnRecord.name) continue;
    const rawArguments = fnRecord.arguments;
    const args = typeof rawArguments === 'string'
      ? rawArguments
      : rawArguments === undefined || rawArguments === null
        ? '{}'
        : JSON.stringify(rawArguments);
    let id = typeof record.id === 'string' && record.id ? record.id : '';
    if (!id || usedIds.has(id)) {
      do {
        generatedToolCallSequence += 1;
        id = `call_${generatedToolCallSequence}`;
      } while (usedIds.has(id));
    }
    usedIds.add(id);
    calls.push({
      id,
      type: 'function',
      function: { name: fnRecord.name, arguments: args },
    });
  }
  return calls;
};

const llmExtraHeaders = (settings: IVoiceLlmSettings): Record<string, string> => {
  const parsed = parseHeaderObject(settings.extraHeaders);
  return parsed.ok && parsed.value ? parsed.value : {};
};

const llmExtraBody = (settings: IVoiceLlmSettings): Record<string, unknown> => {
  const parsed = parseJsonObject(settings.extraBody);
  return parsed.ok && parsed.value ? parsed.value : {};
};

const buildLlmHeaders = (settings: IVoiceLlmSettings, isJsonRequest: boolean): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (isJsonRequest) headers['Content-Type'] = 'application/json';
  if (settings.apiKey.trim()) headers.Authorization = `Bearer ${settings.apiKey.trim()}`;
  for (const [key, value] of Object.entries(llmExtraHeaders(settings))) {
    const lower = key.toLowerCase();
    // Reserved headers are controlled by the provider settings, not extraHeaders.
    if (lower === 'content-type' || lower === 'authorization') continue;
    const existing = Object.keys(headers).find(name => name.toLowerCase() === lower);
    if (existing) headers[existing] = value;
    else headers[key] = value;
  }
  return headers;
};

const normalizeOllamaBaseUrl = (url: string): string => {
  let base = normalizeBaseUrl(url);
  base = base.replace(/\/v1$/i, '');
  base = base.replace(/\/api$/i, '');
  return base.replace(/\/+$/, '');
};

const parseArgumentsObject = (raw: string): Record<string, unknown> => {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const toOpenAiMessages = (messages: ILlmMessage[]): Array<Record<string, unknown>> =>
  messages.map(message => ({
    role: message.role,
    ...(message.content !== undefined ? { content: message.content } : {}),
    ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
    ...(message.tool_call_id ? { tool_call_id: message.tool_call_id } : {}),
  }));

const toOllamaMessages = (messages: ILlmMessage[]): Array<Record<string, unknown>> =>
  messages.map(message => {
    const converted: Record<string, unknown> = { role: message.role };
    if (message.content !== undefined && message.content !== null) converted.content = message.content;
    else if (message.role === 'assistant' || message.role === 'tool') converted.content = '';
    if (message.role === 'assistant' && message.tool_calls?.length) {
      converted.tool_calls = message.tool_calls.map(call => ({
        function: {
          name: call.function.name,
          arguments: parseArgumentsObject(call.function.arguments),
        },
      }));
    }
    if (message.role === 'tool') {
      if (message.tool_call_id) converted.tool_call_id = message.tool_call_id;
      if (message.name) converted.tool_name = message.name;
    }
    return converted;
  });

const createOpenAiLlm = (settings: IVoiceLlmSettings): ILlmProvider => {
  const base = normalizeBaseUrl(settings.url);
  const extraBody = llmExtraBody(settings);
  return {
    chat: async (messages, tools, signal) => {
      const body: Record<string, unknown> = {
        ...extraBody,
        model: settings.model,
        messages: toOpenAiMessages(messages),
        temperature: settings.temperature,
        stream: false,
      };
      if (settings.topP !== 1) body.top_p = settings.topP;
      if (settings.maxTokens > 0) body.max_tokens = settings.maxTokens;
      if (tools.length) {
        body.tools = tools;
        body.tool_choice = 'auto';
      }
      const response = await requestJson<{
        choices?: Array<{ message?: { content?: unknown; tool_calls?: unknown } }>;
      }>(
        `${base}/chat/completions`,
        {
          method: 'POST',
          headers: buildLlmHeaders(settings, true),
          body: JSON.stringify(body),
        },
        VOICE_PROVIDER_TIMEOUTS.llm,
        signal,
      );
      const message = response.choices?.[0]?.message;
      if (!message) throw new Error('LLM response has no choices[0].message');
      const content = typeof message.content === 'string' ? message.content : '';
      return { content, toolCalls: parseToolCalls(message.tool_calls) };
    },
    health: signal => healthFromResponse(
      `${base}/models`,
      { method: 'GET', headers: buildLlmHeaders(settings, false) },
      signal,
    ),
    listModels: async signal => {
      const response = await requestJson<{ data?: Array<{ id?: unknown }> }>(
        `${base}/models`,
        { method: 'GET', headers: buildLlmHeaders(settings, false) },
        VOICE_PROVIDER_TIMEOUTS.health,
        signal,
      );
      if (!Array.isArray(response.data)) return [];
      return response.data
        .map(item => (isPlainRecord(item) && typeof item.id === 'string' ? item.id.trim() : ''))
        .filter(Boolean);
    },
  };
};

const createOllamaLlm = (settings: IVoiceLlmSettings): ILlmProvider => {
  const base = normalizeOllamaBaseUrl(settings.url);
  const extraBody = llmExtraBody(settings);
  const extraOptions = isPlainRecord(extraBody.options) ? extraBody.options : {};
  return {
    chat: async (messages, tools, signal) => {
      const options: Record<string, unknown> = {
        ...extraOptions,
        temperature: settings.temperature,
        top_p: settings.topP,
      };
      if (settings.numCtx > 0) options.num_ctx = settings.numCtx;
      if (settings.maxTokens > 0) options.num_predict = settings.maxTokens;
      const body: Record<string, unknown> = {
        ...extraBody,
        model: settings.model,
        messages: toOllamaMessages(messages),
        stream: false,
        options,
      };
      if (tools.length) body.tools = tools;
      const keepAlive = settings.keepAlive.trim();
      if (keepAlive) body.keep_alive = keepAlive === '-1' ? -1 : keepAlive;
      const response = await requestJson<{
        message?: { content?: unknown; tool_calls?: unknown };
      }>(
        `${base}/api/chat`,
        {
          method: 'POST',
          headers: buildLlmHeaders(settings, true),
          body: JSON.stringify(body),
        },
        VOICE_PROVIDER_TIMEOUTS.llm,
        signal,
      );
      const message = response.message;
      if (!message) throw new Error('Ollama response has no message');
      const content = typeof message.content === 'string' ? message.content : '';
      return { content, toolCalls: parseToolCalls(message.tool_calls) };
    },
    health: signal => healthFromResponse(
      `${base}/api/tags`,
      { method: 'GET', headers: buildLlmHeaders(settings, false) },
      signal,
    ),
    listModels: async signal => {
      const response = await requestJson<{ models?: Array<{ name?: unknown }> }>(
        `${base}/api/tags`,
        { method: 'GET', headers: buildLlmHeaders(settings, false) },
        VOICE_PROVIDER_TIMEOUTS.health,
        signal,
      );
      if (!Array.isArray(response.models)) return [];
      return response.models
        .map(item => (isPlainRecord(item) && typeof item.name === 'string' ? item.name.trim() : ''))
        .filter(Boolean);
    },
    listLoadedModels: async signal => {
      const response = await requestJson<{ models?: Array<{ name?: unknown; model?: unknown }> }>(
        `${base}/api/ps`,
        { method: 'GET', headers: buildLlmHeaders(settings, false) },
        VOICE_PROVIDER_TIMEOUTS.health,
        signal,
      );
      if (!Array.isArray(response.models)) return [];
      return response.models
        .map(item => {
          if (!isPlainRecord(item)) return '';
          if (typeof item.name === 'string' && item.name.trim()) return item.name.trim();
          return typeof item.model === 'string' ? item.model.trim() : '';
        })
        .filter(Boolean);
    },
  };
};

export const createVoiceProviders: TVoiceProvidersFactory = (
  settings: IVoiceSettings,
  options: IVoiceProvidersOptions = {},
): IVoiceProviders => {
  const localVoice = options.localVoice ?? getLocalVoiceRuntime();
  const rawAsr = settings.asr.provider === 'openai'
    ? createOpenAiAsr(settings.asr)
    : createLocalAsr(settings.asr, localVoice);
  const checkTurn = rawAsr.checkTurn;
  const asr: IAsrProvider = {
    transcribe: async (pcm, sampleRate, signal) => {
      const rawText = await rawAsr.transcribe(pcm, sampleRate, signal);
      return applyVoiceDictionary(rawText, {
        customWords: settings.asr.customWords,
        replacements: settings.asr.replacements,
      });
    },
    ...(checkTurn ? { checkTurn } : {}),
    ...(rawAsr.health ? { health: rawAsr.health } : {}),
  };
  // sherpa/piper and gigaedge run in the in-hub JS worker runtime.
  const rawTts = settings.tts.provider === 'openai'
    ? createOpenAiTts(settings.tts)
    : createLocalTts(settings.tts, localVoice, settings.tts.provider);
  const tts: ITtsProvider = {
    synthesize: async (text, signal) => {
      const result = await rawTts.synthesize(text, signal);
      return { ...result, pcm: limitTtsPcm(result.pcm) };
    },
    ...(rawTts.health ? { health: rawTts.health } : {}),
  };
  const llm = settings.llm.provider === 'ollama'
    ? createOllamaLlm(settings.llm)
    : createOpenAiLlm(settings.llm);

  const health = async (signal?: AbortSignal) => {
    const run = (provider: { health?: (signal?: AbortSignal) => Promise<IProviderHealth> }): Promise<IProviderHealth> => {
      if (!provider.health) return Promise.resolve({ ok: false, message: 'Health check is not supported' });
      return provider.health(signal).catch(error => ({ ok: false, message: errorMessage(error) }));
    };
    const [asrHealth, ttsHealth, llmHealth] = await Promise.all([
      run(asr),
      run(tts),
      run(llm),
    ]);
    return { asr: asrHealth, tts: ttsHealth, llm: llmHealth };
  };

  return { asr, tts, llm, health };
};
