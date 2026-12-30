export const VOICE_SETTINGS_SCHEMA_VERSION = 2;

export type TVoiceAsrProvider = 'sherpa' | 'openai';
export type TVoiceTtsProvider = 'sherpa' | 'openai' | 'gigaedge';
export type TVoiceLlmProvider = 'openai' | 'ollama';
export type TVoiceTtsOutput = 'hub' | 'client' | 'none';

export interface IVoiceAsrSettings {
  provider: TVoiceAsrProvider;
  url: string;
  model: string;
  language: string;
  apiKey: string;
  hasApiKey?: boolean;
  apiKeyPreview?: string;
  customWords: string;
  replacements: string;
}

export interface IVoiceTtsSettings {
  provider: TVoiceTtsProvider;
  url: string;
  model: string;
  voice: string;
  sampleRate: number;
  output: TVoiceTtsOutput;
  apiKey: string;
  hasApiKey?: boolean;
  apiKeyPreview?: string;
}

export interface IVoiceLlmSettings {
  provider: TVoiceLlmProvider;
  url: string;
  model: string;
  apiKey: string;
  hasApiKey?: boolean;
  apiKeyPreview?: string;
  systemPrompt: string;
  temperature: number;
  toolsEnabled: boolean;
  topP: number;
  maxTokens: number;
  numCtx: number;
  keepAlive: string;
  extraHeaders: string;
  extraBody: string;
}

export interface IVoiceVadSettings {
  silenceMs: number;
  maxUtteranceMs: number;
  threshold: number;
}

export interface IVoiceSettings {
  asr: IVoiceAsrSettings;
  tts: IVoiceTtsSettings;
  llm: IVoiceLlmSettings;
  vad: IVoiceVadSettings;
  historyTurns: number;
}

export interface IVoiceProviderOption<T extends string = string> {
  value: T;
  label: string;
  description: string;
  models: string[];
}

export interface IVoiceProviderCatalog {
  asr: { providers: IVoiceProviderOption<TVoiceAsrProvider>[] };
  tts: { providers: IVoiceProviderOption<TVoiceTtsProvider>[] };
  llm: { providers: IVoiceProviderOption<TVoiceLlmProvider>[] };
}

export const DEFAULT_VOICE_SETTINGS: IVoiceSettings = {
  asr: {
    provider: 'sherpa',
    url: '',
    model: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
    language: 'ru',
    apiKey: '',
    customWords: '',
    replacements: '',
  },
  tts: {
    provider: 'sherpa',
    url: '',
    model: 'vits-piper-ru_RU-dmitri-medium',
    voice: 'dmitri',
    sampleRate: 22050,
    output: 'hub',
    apiKey: '',
  },
  llm: {
    provider: 'openai',
    url: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b-instruct',
    apiKey: '',
    systemPrompt: 'Ты — голосовой ассистент умного дома Vuesp. Отвечай кратко, по-русски, дружелюбно. Для управления устройствами используй доступные инструменты. Не придумывай устройства; если не нашёл подходящее, скажи об этом. Ответ должен быть удобен для озвучивания: без markdown, списков и лишних пояснений.',
    temperature: 0.3,
    toolsEnabled: true,
    topP: 1,
    maxTokens: 0,
    numCtx: 0,
    keepAlive: '',
    extraHeaders: '',
    extraBody: '',
  },
  vad: {
    silenceMs: 900,
    maxUtteranceMs: 12000,
    threshold: 150,
  },
  historyTurns: 6,
};

export const VOICE_PROVIDER_CATALOG: IVoiceProviderCatalog = {
  asr: {
    providers: [
      {
        value: 'sherpa',
        label: 'Локальные модели (в хабе)',
        description: 'Распознавание работает внутри хаба, внешний сервер не нужен',
        models: [
          'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
          'sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16',
          'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28',
        ],
      },
      {
        value: 'openai',
        label: 'Сетевой сервер (OpenAI-compatible)',
        description: '',
        models: [],
      },
    ],
  },
  tts: {
    providers: [
      {
        value: 'sherpa',
        label: 'Локальные голоса (piper в хабе)',
        description: '',
        models: [
          'vits-piper-ru_RU-dmitri-medium',
          'vits-piper-ru_RU-irina-medium',
          'vits-piper-ru_RU-denis-medium',
          'vits-piper-ru_RU-ruslan-medium',
        ],
      },
      {
        value: 'openai',
        label: 'Сетевой сервер (OpenAI-compatible)',
        description: '',
        models: [],
      },
      {
        value: 'gigaedge',
        label: 'Локальный GigaEdge (в хабе)',
        description: '',
        models: ['gigaedge-ru'],
      },
    ],
  },
  llm: {
    providers: [
      {
        value: 'openai',
        label: 'Сетевой сервер (OpenAI-compatible)',
        description: '',
        models: [],
      },
      {
        value: 'ollama',
        label: 'Ollama (API)',
        description: '',
        models: ['qwen2.5:1.5b-instruct', 'qwen2.5:7b-instruct', 'llama3.2:3b'],
      },
    ],
  },
};

const ASR_PROVIDERS: readonly TVoiceAsrProvider[] = ['sherpa', 'openai'];
export const VOICE_ASR_DICTIONARY_MAX_LENGTH = 20_000;
export const VOICE_TTS_PROVIDERS: readonly TVoiceTtsProvider[] = ['sherpa', 'openai', 'gigaedge'];
const LLM_PROVIDERS: readonly TVoiceLlmProvider[] = ['openai', 'ollama'];
const VOICE_TTS_OUTPUTS: readonly TVoiceTtsOutput[] = ['hub', 'client', 'none'];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export type TJsonObjectParseResult =
  | { ok: true; value: Record<string, unknown> | null }
  | { ok: false; error: string };

export type THeaderObjectParseResult =
  | { ok: true; value: Record<string, string> | null }
  | { ok: false; error: string };

export const parseJsonObject = (raw: string): TJsonObjectParseResult => {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!isRecord(parsed)) return { ok: false, error: 'must be a JSON object' };
    return { ok: true, value: parsed };
  } catch {
    return { ok: false, error: 'invalid JSON' };
  }
};

export const parseHeaderObject = (raw: string): THeaderObjectParseResult => {
  const parsed = parseJsonObject(raw);
  if (!parsed.ok) return parsed;
  if (!parsed.value) return { ok: true, value: null };
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed.value)) {
    if (typeof value !== 'string') {
      return { ok: false, error: `header "${key}" must be a string` };
    }
    headers[key] = value;
  }
  return { ok: true, value: headers };
};

const readString = (value: unknown, fallback: string): string =>
  typeof value === 'string' ? value.trim() : fallback;

export const urlOrigin = (value: string): string => {
  const trimmed = value.trim();
  try {
    return new URL(trimmed).origin;
  } catch {
    return trimmed.replace(/\/+$/, '');
  }
};

const readDictionary = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, VOICE_ASR_DICTIONARY_MAX_LENGTH);
};

const readNumber = (
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number => {
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string' && value.trim()
      ? Number(value)
      : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

const readBoolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback;

export const KEEP_ALIVE_PATTERN = /^(?:-?\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h)|-?\d+)$/;

export const isValidKeepAlive = (value: string): boolean =>
  value === '' || KEEP_ALIVE_PATTERN.test(value);

const readKeepAlive = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return '';
  return isValidKeepAlive(trimmed) ? trimmed : fallback;
};

const readJsonSetting = (
  value: unknown,
  fallback: string,
  isValid: (raw: string) => boolean,
): string => {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed) return '';
  return isValid(trimmed) ? trimmed : fallback;
};

const readEnum = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => {
  if (typeof value !== 'string') return fallback;
  return (allowed as readonly string[]).includes(value) ? value as T : fallback;
};

const resolveApiKey = (
  input: Record<string, unknown>,
  baseKey: string,
  isProviderOrOriginChanged: boolean,
): string => {
  const value = input.apiKey;
  if (value === null) return '';
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) return trimmed;
    // An empty string means "keep the saved key" only while provider and origin are the same.
    return isProviderOrOriginChanged ? '' : baseKey;
  }
  return isProviderOrOriginChanged ? '' : baseKey;
};

export const validateVoiceSettingsInput = (input: unknown): string | undefined => {
  if (!isRecord(input)) return 'settings must be an object';
  const sections = [
    ['asr', ASR_PROVIDERS],
    ['tts', VOICE_TTS_PROVIDERS],
    ['llm', LLM_PROVIDERS],
  ] as const;
  for (const [section, allowed] of sections) {
    const value = input[section];
    if (value === undefined) continue;
    if (!isRecord(value)) return `${section} must be an object`;
    if ('provider' in value && value.provider !== undefined && !(allowed as readonly unknown[]).includes(value.provider)) {
      return `invalid ${section} provider`;
    }
  }
  if ('vad' in input && input.vad !== undefined && !isRecord(input.vad)) return 'vad must be an object';

  const tts = input.tts;
  if (isRecord(tts) && tts.output !== undefined) {
    if (typeof tts.output !== 'string' || !(VOICE_TTS_OUTPUTS as readonly string[]).includes(tts.output)) {
      return 'invalid tts.output';
    }
  }

  const asr = input.asr;
  if (isRecord(asr)) {
    for (const key of ['customWords', 'replacements'] as const) {
      const value = asr[key];
      if (value === undefined) continue;
      if (typeof value !== 'string') return `asr.${key} must be a string`;
      if (value.length > VOICE_ASR_DICTIONARY_MAX_LENGTH) {
        return `asr.${key} must be at most ${VOICE_ASR_DICTIONARY_MAX_LENGTH} characters`;
      }
    }
  }

  const llm = input.llm;
  if (isRecord(llm)) {
    if (llm.topP !== undefined) {
      if (typeof llm.topP !== 'number' || !Number.isFinite(llm.topP) || llm.topP < 0 || llm.topP > 1) {
        return 'llm.topP must be a number 0..1';
      }
    }
    if (llm.maxTokens !== undefined) {
      if (typeof llm.maxTokens !== 'number' || !Number.isFinite(llm.maxTokens) || llm.maxTokens < 0 || llm.maxTokens > 32768) {
        return 'llm.maxTokens must be a number 0..32768';
      }
    }
    if (llm.numCtx !== undefined) {
      if (typeof llm.numCtx !== 'number' || !Number.isFinite(llm.numCtx) || llm.numCtx < 0 || llm.numCtx > 262144) {
        return 'llm.numCtx must be a number 0..262144';
      }
    }
    if (llm.keepAlive !== undefined) {
      if (typeof llm.keepAlive !== 'string') return 'llm.keepAlive must be a string';
      const keepAlive = llm.keepAlive.trim();
      if (keepAlive && !isValidKeepAlive(keepAlive)) {
        return 'llm.keepAlive must be a duration like 5m, 30s, 500ms or -1';
      }
    }
    if (llm.extraHeaders !== undefined) {
      if (typeof llm.extraHeaders !== 'string') return 'llm.extraHeaders must be a string';
      const parsed = parseHeaderObject(llm.extraHeaders);
      if (!parsed.ok) return `llm.extraHeaders: ${parsed.error}`;
    }
    if (llm.extraBody !== undefined) {
      if (typeof llm.extraBody !== 'string') return 'llm.extraBody must be a string';
      const parsed = parseJsonObject(llm.extraBody);
      if (!parsed.ok) return `llm.extraBody: ${parsed.error}`;
    }
  }
  return undefined;
};

/**
 * Merges arbitrary JSON input with the base settings. Provider switches or
 * endpoint origin changes clear a saved API key unless a new key is explicitly
 * supplied; `null` always clears the key. `hasApiKey` is never carried into
 * the persisted result.
 */
export const normalizeVoiceSettings = (
  input: unknown,
  base: IVoiceSettings = DEFAULT_VOICE_SETTINGS,
): IVoiceSettings => {
  const source = isRecord(input) ? input : {};
  const rawAsr = isRecord(source.asr) ? source.asr : {};
  const rawTts = isRecord(source.tts) ? source.tts : {};
  const rawLlm = isRecord(source.llm) ? source.llm : {};
  const rawVad = isRecord(source.vad) ? source.vad : {};

  const asrProvider = readEnum(rawAsr.provider, ASR_PROVIDERS, base.asr.provider);
  const ttsProvider = readEnum(rawTts.provider, VOICE_TTS_PROVIDERS, base.tts.provider);
  const llmProvider = readEnum(rawLlm.provider, LLM_PROVIDERS, base.llm.provider);
  const asrUrl = asrProvider === 'sherpa' ? '' : readString(rawAsr.url, base.asr.url);
  const ttsUrl = ttsProvider === 'sherpa' || ttsProvider === 'gigaedge'
    ? ''
    : readString(rawTts.url, base.tts.url);
  const llmUrl = readString(rawLlm.url, base.llm.url);

  const asr: IVoiceAsrSettings = {
    provider: asrProvider,
    url: asrUrl,
    model: readString(rawAsr.model, base.asr.model),
    language: readString(rawAsr.language, base.asr.language),
    apiKey: resolveApiKey(
      rawAsr,
      base.asr.apiKey,
      asrProvider !== base.asr.provider || urlOrigin(asrUrl) !== urlOrigin(base.asr.url),
    ),
    customWords: readDictionary(rawAsr.customWords, base.asr.customWords),
    replacements: readDictionary(rawAsr.replacements, base.asr.replacements),
  };
  const tts: IVoiceTtsSettings = {
    provider: ttsProvider,
    url: ttsUrl,
    model: readString(rawTts.model, base.tts.model),
    voice: readString(rawTts.voice, base.tts.voice),
    sampleRate: Math.round(readNumber(rawTts.sampleRate, base.tts.sampleRate, 8000, 48000)),
    output: readEnum(rawTts.output, VOICE_TTS_OUTPUTS, base.tts.output),
    apiKey: resolveApiKey(
      rawTts,
      base.tts.apiKey,
      ttsProvider !== base.tts.provider || urlOrigin(ttsUrl) !== urlOrigin(base.tts.url),
    ),
  };
  const llm: IVoiceLlmSettings = {
    provider: llmProvider,
    url: llmUrl,
    model: readString(rawLlm.model, base.llm.model),
    apiKey: resolveApiKey(
      rawLlm,
      base.llm.apiKey,
      llmProvider !== base.llm.provider || urlOrigin(llmUrl) !== urlOrigin(base.llm.url),
    ),
    systemPrompt: readString(rawLlm.systemPrompt, base.llm.systemPrompt),
    temperature: readNumber(rawLlm.temperature, base.llm.temperature, 0, 2),
    toolsEnabled: readBoolean(rawLlm.toolsEnabled, base.llm.toolsEnabled),
    topP: readNumber(rawLlm.topP, base.llm.topP, 0, 1),
    maxTokens: Math.round(readNumber(rawLlm.maxTokens, base.llm.maxTokens, 0, 32768)),
    numCtx: Math.round(readNumber(rawLlm.numCtx, base.llm.numCtx, 0, 262144)),
    keepAlive: readKeepAlive(rawLlm.keepAlive, base.llm.keepAlive),
    extraHeaders: readJsonSetting(
      rawLlm.extraHeaders,
      base.llm.extraHeaders,
      raw => parseHeaderObject(raw).ok,
    ),
    extraBody: readJsonSetting(
      rawLlm.extraBody,
      base.llm.extraBody,
      raw => parseJsonObject(raw).ok,
    ),
  };

  return {
    asr,
    tts,
    llm,
    vad: {
      silenceMs: Math.round(readNumber(rawVad.silenceMs, base.vad.silenceMs, 200, 5000)),
      maxUtteranceMs: Math.round(readNumber(rawVad.maxUtteranceMs, base.vad.maxUtteranceMs, 1000, 60000)),
      threshold: Math.round(readNumber(rawVad.threshold, base.vad.threshold, 1, 5000)),
    },
    historyTurns: Math.round(readNumber(source.historyTurns, base.historyTurns, 0, 20)),
  };
};

export const maskApiKey = (value: string): string => {
  const trimmed = value.trim();
  if (!trimmed) return '';
  return `${trimmed.slice(0, 5)}${'*'.repeat(Math.max(0, trimmed.length - 5))}`;
};

export const toPublicVoiceSettings = (settings: IVoiceSettings): IVoiceSettings => ({
  asr: {
    provider: settings.asr.provider,
    url: settings.asr.url,
    model: settings.asr.model,
    language: settings.asr.language,
    apiKey: '',
    hasApiKey: Boolean(settings.asr.apiKey),
    apiKeyPreview: maskApiKey(settings.asr.apiKey),
    customWords: settings.asr.customWords,
    replacements: settings.asr.replacements,
  },
  tts: {
    provider: settings.tts.provider,
    url: settings.tts.url,
    model: settings.tts.model,
    voice: settings.tts.voice,
    sampleRate: settings.tts.sampleRate,
    output: settings.tts.output,
    apiKey: '',
    hasApiKey: Boolean(settings.tts.apiKey),
    apiKeyPreview: maskApiKey(settings.tts.apiKey),
  },
  llm: {
    provider: settings.llm.provider,
    url: settings.llm.url,
    model: settings.llm.model,
    apiKey: '',
    hasApiKey: Boolean(settings.llm.apiKey),
    apiKeyPreview: maskApiKey(settings.llm.apiKey),
    systemPrompt: settings.llm.systemPrompt,
    temperature: settings.llm.temperature,
    toolsEnabled: settings.llm.toolsEnabled,
    topP: settings.llm.topP,
    maxTokens: settings.llm.maxTokens,
    numCtx: settings.llm.numCtx,
    keepAlive: settings.llm.keepAlive,
    extraHeaders: settings.llm.extraHeaders,
    extraBody: settings.llm.extraBody,
  },
  vad: { ...settings.vad },
  historyTurns: settings.historyTurns,
});
