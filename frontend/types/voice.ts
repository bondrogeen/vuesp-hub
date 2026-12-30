import type {
  IVoiceAsrSettings,
  IVoiceLlmSettings,
  IVoiceProviderCatalog,
  IVoiceSettings,
  IVoiceTtsSettings,
  IVoiceVadSettings,
  TVoiceAsrProvider,
  TVoiceLlmProvider,
  TVoiceTtsProvider,
} from '@root/shared/voiceSettings.ts';

export interface IVoiceSettingsResponse {
  settings: IVoiceSettings;
  catalog: IVoiceProviderCatalog;
}

export interface IVoiceHealthResult {
  ok: boolean;
  message?: string;
}

export interface IVoiceHealthResults {
  asr: IVoiceHealthResult;
  tts: IVoiceHealthResult;
  llm: IVoiceHealthResult;
}

export interface IVoiceHealthResponse {
  results: IVoiceHealthResults;
}

export interface IVoiceSelectOption {
  name: string;
  value: string;
  description?: string;
}

export interface IVoiceSettingsSaveResponse {
  settings: IVoiceSettings;
}

export type TVoiceSettingsSection = 'asr' | 'tts' | 'llm';

export type TVoiceAsrSettingsPayload = Omit<IVoiceAsrSettings, 'apiKey' | 'hasApiKey' | 'apiKeyPreview'> & {
  apiKey: string | null;
};

export type TVoiceTtsSettingsPayload = Omit<IVoiceTtsSettings, 'apiKey' | 'hasApiKey' | 'apiKeyPreview'> & {
  apiKey: string | null;
};

export type TVoiceLlmSettingsPayload = Omit<IVoiceLlmSettings, 'apiKey' | 'hasApiKey' | 'apiKeyPreview'> & {
  apiKey: string | null;
};

export interface IVoiceSettingsPayload {
  asr: TVoiceAsrSettingsPayload;
  tts: TVoiceTtsSettingsPayload;
  llm: TVoiceLlmSettingsPayload;
  vad: IVoiceVadSettings;
  historyTurns: number;
}

export interface IVoiceLabTtsRequest {
  text: string;
  provider: TVoiceTtsProvider;
  url?: string;
  model: string;
  voice: string;
  sampleRate: number;
  apiKey?: string;
}

export interface IVoiceLabAsrRequest {
  pcmBase64: string;
  sampleRate: number;
  language: string;
  provider: TVoiceAsrProvider;
  url?: string;
  model: string;
  apiKey?: string;
  customWords?: string;
  replacements?: string;
}

export interface IVoicePiperPhonemizeStatus {
  installed: boolean;
  supported: boolean;
  version: string;
  platform: string;
  path?: string;
  license: string;
}

export interface IVoiceLabAsrResponse {
  text: string;
}

export interface IVoiceLabAudioResult {
  blob: Blob;
  sampleRate: number;
  bytes: number;
}

export interface IVoiceLabTtsMeta {
  sampleRate: number;
  bytes: number;
  durationSec: number;
}

export interface IVoiceLabLlmChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface IVoiceLabLlmChatRequest {
  messages: IVoiceLabLlmChatMessage[];
  llm: Record<string, unknown>;
}

export interface IVoiceLabLlmChatResponse {
  content: string;
}

export interface IVoiceLabLlmModelsRequest {
  provider?: TVoiceLlmProvider;
  url?: string;
  model?: string;
  apiKey?: string | null;
  extraHeaders?: string;
}

export interface IVoiceLabLlmModelsResponse {
  models: string[];
  loaded?: string[];
}

export interface IVoiceLabAsrModelsRequest {
  provider?: TVoiceAsrProvider;
  url?: string;
  apiKey?: string | null;
}

export interface IVoiceLabAsrModelsResponse {
  models: string[];
}

export interface IVoiceLabTtsModelsRequest {
  provider?: TVoiceTtsProvider;
  url?: string;
  apiKey?: string | null;
}

export interface IVoiceLabTtsModelsResponse {
  models: string[];
}
