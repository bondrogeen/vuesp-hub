import type {
  IVoiceProviderCatalog,
  IVoiceSettings,
  TVoiceAsrProvider,
  TVoiceLlmProvider,
  TVoiceTtsProvider,
} from '@root/shared/voiceSettings.ts';
import type {
  IVoiceSelectOption,
  IVoiceSettingsPayload,
  TVoiceSettingsSection,
} from '@/types/voice.ts';

export const clonePublicVoiceSettings = (settings: IVoiceSettings): IVoiceSettings => ({
  asr: {
    provider: settings.asr.provider,
    url: settings.asr.url,
    model: settings.asr.model,
    language: settings.asr.language,
    apiKey: '',
    hasApiKey: Boolean(settings.asr.hasApiKey),
    apiKeyPreview: settings.asr.apiKeyPreview ?? '',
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
    hasApiKey: Boolean(settings.tts.hasApiKey),
    apiKeyPreview: settings.tts.apiKeyPreview ?? '',
  },
  llm: {
    provider: settings.llm.provider,
    url: settings.llm.url,
    model: settings.llm.model,
    apiKey: '',
    hasApiKey: Boolean(settings.llm.hasApiKey),
    apiKeyPreview: settings.llm.apiKeyPreview ?? '',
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

const LOCAL_PROVIDER_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

export const isLocalProviderUrl = (url: string): boolean => {
  const trimmed = url.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return LOCAL_PROVIDER_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
};

const buildSectionApiKey = (
  provider: string,
  url: string,
  apiKey: string,
  isClearing: boolean | undefined,
): string | null => {
  const needsApiKey = provider === 'openai' && !isLocalProviderUrl(url);
  if (!needsApiKey) return '';
  return isClearing ? null : apiKey.trim();
};

export const buildVoiceSettingsPayload = (
  settings: IVoiceSettings,
  clearSections: Partial<Record<TVoiceSettingsSection, boolean>> = {},
): IVoiceSettingsPayload => ({
  asr: {
    provider: settings.asr.provider,
    url: settings.asr.url,
    model: settings.asr.model,
    language: settings.asr.language,
    apiKey: buildSectionApiKey(settings.asr.provider, settings.asr.url, settings.asr.apiKey, clearSections.asr),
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
    apiKey: buildSectionApiKey(settings.tts.provider, settings.tts.url, settings.tts.apiKey, clearSections.tts),
  },
  llm: {
    provider: settings.llm.provider,
    url: settings.llm.url,
    model: settings.llm.model,
    apiKey: buildSectionApiKey(settings.llm.provider, settings.llm.url, settings.llm.apiKey, clearSections.llm),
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

export const voiceProviderLabel = (
  section: TVoiceSettingsSection,
  value: string,
  translate: (key: string) => string,
): string => translate(`voice.settings.providerLabels.${section}.${value}`);

export const voiceProviderDescription = (
  section: TVoiceSettingsSection,
  value: string,
  translate: (key: string) => string,
): string => translate(`voice.settings.providerDescriptions.${section}.${value}`);

export const voiceProviderOptions = (
  section: TVoiceSettingsSection,
  values: readonly string[],
  translate: (key: string) => string,
): IVoiceSelectOption[] =>
  values.map(value => ({
    name: voiceProviderLabel(section, value, translate),
    value,
    description: voiceProviderDescription(section, value, translate),
  }));

export type TVoiceConnectionState = 'idle' | 'loading' | 'ok' | 'error';

export type TVoiceConnectionStatusKind = 'idle' | 'configure' | 'checking' | 'ok' | 'error';

export const resolveVoiceConnectionStatus = (
  isReady: boolean,
  state: TVoiceConnectionState,
): TVoiceConnectionStatusKind => {
  if (!isReady) return 'configure';
  if (state === 'loading') return 'checking';
  if (state === 'error') return 'error';
  if (state === 'ok') return 'ok';
  return 'idle';
};

export type TVoiceSaveBlockReason =
  | 'localModel'
  | 'connectionNotReady'
  | 'connectionNotChecked'
  | 'serverModel'
  | 'voice'
  | 'noChanges';

export interface IVoiceSaveAvailabilityInput {
  isLocal: boolean;
  model: string;
  isLocalModelInstalled: boolean;
  isConnectionReady: boolean;
  connectionState: TVoiceConnectionState;
  availableModels: readonly string[];
  voice?: string;
  availableVoices?: readonly string[];
  isDirty?: boolean;
}

export interface IVoiceSaveAvailability {
  canSave: boolean;
  reason: TVoiceSaveBlockReason | null;
}

export const VOICE_SAVE_BLOCK_REASON_KEYS: Record<TVoiceSaveBlockReason, string> = {
  localModel: 'voice.settings.saveBlockedLocalModel',
  connectionNotReady: 'voice.settings.saveBlockedConnection',
  connectionNotChecked: 'voice.settings.saveBlockedConnectionCheck',
  serverModel: 'voice.settings.saveBlockedServerModel',
  voice: 'voice.settings.saveBlockedVoice',
  noChanges: 'voice.settings.saveBlockedNoChanges',
};

export const checkVoiceSaveAvailability = (
  input: IVoiceSaveAvailabilityInput,
): IVoiceSaveAvailability => {
  const model = input.model.trim();
  if (input.isLocal) {
    if (!model || !input.isLocalModelInstalled) {
      return { canSave: false, reason: 'localModel' };
    }
  } else {
    if (!input.isConnectionReady) {
      return { canSave: false, reason: 'connectionNotReady' };
    }
    if (input.connectionState !== 'ok') {
      return { canSave: false, reason: 'connectionNotChecked' };
    }
    if (!model || !input.availableModels.includes(model)) {
      return { canSave: false, reason: 'serverModel' };
    }
  }
  if (input.availableVoices !== undefined) {
    const voice = (input.voice ?? '').trim();
    if (!voice || !input.availableVoices.includes(voice)) {
      return { canSave: false, reason: 'voice' };
    }
  }
  if (input.isDirty === false) {
    return { canSave: false, reason: 'noChanges' };
  }
  return { canSave: true, reason: null };
};

export const voiceProviderModels = (
  catalog: IVoiceProviderCatalog,
  section: TVoiceSettingsSection,
  provider: string,
): string[] => catalog[section].providers.find(item => item.value === provider)?.models ?? [];

export const parseDictionaryWords = (value: string): string[] => {
  if (!value || typeof value !== 'string') return [];
  const seen = new Set<string>();
  const words: string[] = [];
  for (const line of value.split(/\r?\n/)) {
    const trimmedLine = line.trim();
    if (!trimmedLine || trimmedLine.startsWith('#')) continue;
    for (const part of trimmedLine.split(/[,;]+/)) {
      const word = part.trim();
      if (!word || word.startsWith('#')) continue;
      const key = word.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      words.push(word);
    }
  }
  return words;
};

export const serializeDictionaryWords = (words: readonly string[]): string =>
  parseDictionaryWords(words.join('\n')).join('\n');

export const VOICE_ASR_LANGUAGE_VALUES = ['auto', 'ru', 'en'] as const;
export type TVoiceAsrLanguage = (typeof VOICE_ASR_LANGUAGE_VALUES)[number];

export const supportsAsrLanguage = (provider: TVoiceAsrProvider, model: string): boolean =>
  provider === 'openai' || model.trim().toLowerCase().includes('whisper');

export const voiceAsrLanguageOptions = (
  translate: (key: string) => string,
  currentValue?: string,
): IVoiceSelectOption[] => {
  const known = [...VOICE_ASR_LANGUAGE_VALUES] as string[];
  const values = [...known];
  const current = currentValue?.trim();
  if (current && !values.includes(current)) values.push(current);
  return values.map(value => ({
    name: known.includes(value) ? translate(`voice.pages.asr.languages.${value}`) : value,
    value,
  }));
};

const VOICE_ASR_KNOWN_LANGUAGE_CODES = new Set<string>([
  ...VOICE_ASR_LANGUAGE_VALUES,
  'bg', 'hr', 'cs', 'da', 'nl', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it',
  'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'sk', 'sl', 'es', 'sv', 'uk',
]);

export const voiceAsrLanguageOptionsForModel = (
  languages: readonly string[],
  translate: (key: string) => string,
  currentValue?: string,
  options: { allowAuto?: boolean } = {},
): IVoiceSelectOption[] => {
  const values: string[] = [];
  if (options.allowAuto) values.push('auto');
  for (const language of languages) {
    const normalized = language.trim().toLowerCase();
    if (!normalized || values.includes(normalized)) continue;
    values.push(normalized);
  }
  const current = currentValue?.trim().toLowerCase();
  if (current && !values.includes(current)) values.push(current);
  return values.map(value => ({
    name: VOICE_ASR_KNOWN_LANGUAGE_CODES.has(value)
      ? translate(`voice.pages.asr.languages.${value}`)
      : value,
    value,
  }));
};

export const parseFiniteNumber = (value: string): number | null => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

export interface IVoiceTtsProviderDefaults {
  url: string;
  model: string;
  voice: string;
  sampleRate: number;
}

export interface IVoiceAsrProviderDefaults {
  url: string;
  model: string;
  language: string;
}

export interface IVoiceLlmProviderDefaults {
  url: string;
  model: string;
}

export const VOICE_TTS_PROVIDER_DEFAULTS: Record<TVoiceTtsProvider, IVoiceTtsProviderDefaults> = {
  sherpa: {
    url: '',
    model: 'vits-piper-ru_RU-dmitri-medium',
    voice: 'dmitri',
    sampleRate: 22_050,
  },
  gigaedge: {
    url: '',
    model: 'gigaedge-ru',
    voice: 'ru-giga-f01',
    sampleRate: 24_000,
  },
  openai: {
    url: 'https://api.openai.com/v1',
    model: '',
    voice: 'alloy',
    sampleRate: 24_000,
  },
};

export const VOICE_ASR_PROVIDER_DEFAULTS: Record<TVoiceAsrProvider, IVoiceAsrProviderDefaults> = {
  sherpa: {
    url: '',
    model: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
    language: 'ru',
  },
  openai: {
    url: 'https://api.openai.com/v1',
    model: '',
    // OpenAI /models не отдаёт список языков — язык выбираем из generic-кодов auto/ru/en,
    // по умолчанию автоопределение.
    language: 'auto',
  },
};

export const VOICE_LLM_PROVIDER_DEFAULTS: Record<TVoiceLlmProvider, IVoiceLlmProviderDefaults> = {
  ollama: {
    url: 'http://127.0.0.1:11434',
    model: 'qwen2.5:7b-instruct',
  },
  openai: {
    url: 'https://api.openai.com/v1',
    model: '',
  },
};

const LLM_PRESET_URLS = [
  'http://127.0.0.1:11434',
  'http://127.0.0.1:11434/v1',
  'http://127.0.0.1:8080/v1',
  'http://127.0.0.1:8000/v1',
  'http://127.0.0.1:1234/v1',
  'https://api.openai.com/v1',
  'https://api.deepseek.com/v1',
];

const uniqueUrls = (urls: readonly string[]): string[] => [...new Set(urls)];

export const VOICE_TTS_KNOWN_URLS = uniqueUrls(
  Object.values(VOICE_TTS_PROVIDER_DEFAULTS).map(item => item.url),
);

export const VOICE_ASR_KNOWN_URLS = uniqueUrls(
  Object.values(VOICE_ASR_PROVIDER_DEFAULTS).map(item => item.url),
);

export const VOICE_LLM_KNOWN_URLS = uniqueUrls([
  ...Object.values(VOICE_LLM_PROVIDER_DEFAULTS).map(item => item.url),
  ...LLM_PRESET_URLS,
]);

export const VOICE_LLM_KNOWN_MODELS = uniqueUrls(
  Object.values(VOICE_LLM_PROVIDER_DEFAULTS).map(item => item.model).filter(Boolean),
);

const normalizeUrlForCompare = (url: string): string => url.trim().replace(/\/+$/, '');

export const isKnownProviderUrl = (url: string, knownUrls: readonly string[]): boolean => {
  const normalized = normalizeUrlForCompare(url);
  if (!normalized) return false;
  return knownUrls.some(item => normalizeUrlForCompare(item) === normalized);
};

export const resolveProviderUrl = (
  currentUrl: string,
  targetDefaultUrl: string,
  knownUrls: readonly string[],
): string => {
  if (!targetDefaultUrl) return '';
  const trimmed = currentUrl.trim();
  if (!trimmed || isKnownProviderUrl(trimmed, knownUrls)) return targetDefaultUrl;
  return currentUrl;
};

export const resolveProviderModel = (
  currentModel: string,
  targetDefaultModel: string,
  knownModels: readonly string[],
): string => {
  const trimmed = currentModel.trim();
  if (!trimmed) return targetDefaultModel;
  return knownModels.includes(trimmed) && trimmed !== targetDefaultModel
    ? targetDefaultModel
    : currentModel;
};
