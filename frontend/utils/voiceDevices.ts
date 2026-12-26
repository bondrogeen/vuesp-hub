import type { IVoiceCapabilities, TVoiceEndpointKind } from '@root/shared/voiceProtocol.ts';
import type { IVoiceProfileOverrides } from '@root/shared/voiceProfiles.ts';
import type { IVoiceTtsSettings, TVoiceTtsOutput, TVoiceTtsProvider } from '@root/shared/voiceSettings.ts';
import type { IVoiceSelectOption } from '@/types/voice.ts';
import type { IVoiceTtsOverrideForm } from '@/types/voiceDevices.ts';
import {
  VOICE_TTS_KNOWN_URLS,
  VOICE_TTS_PROVIDER_DEFAULTS,
  isLocalProviderUrl,
  resolveProviderUrl,
  type IVoiceTtsProviderDefaults,
} from '@/utils/voiceSettings.ts';

export type TVoiceEndpointKindFilter = 'all' | TVoiceEndpointKind;

export const VOICE_ENDPOINT_KINDS: readonly TVoiceEndpointKind[] = ['esp32', 'android', 'usb', 'web', 'custom'];
export const VOICE_ENDPOINT_KIND_FILTERS: readonly TVoiceEndpointKindFilter[] = ['all', ...VOICE_ENDPOINT_KINDS];
export const VOICE_TTS_OUTPUT_VALUES: readonly TVoiceTtsOutput[] = ['hub', 'client', 'none'];

export const VOICE_DEVICE_ERROR_KEYS: Readonly<Record<string, string>> = {
  PROFILE_IN_USE: 'voice.pages.devices.errors.PROFILE_IN_USE',
  ENDPOINT_ACTIVE: 'voice.pages.devices.errors.ENDPOINT_ACTIVE',
  INVALID_PROFILE: 'voice.pages.devices.errors.INVALID_PROFILE',
  INVALID_ENDPOINT: 'voice.pages.devices.errors.INVALID_ENDPOINT',
  INVALID_ASSIGN: 'voice.pages.devices.errors.INVALID_ASSIGN',
  PROFILE_NOT_FOUND: 'voice.pages.devices.errors.PROFILE_NOT_FOUND',
  ENDPOINT_NOT_FOUND: 'voice.pages.devices.errors.ENDPOINT_NOT_FOUND',
};

export interface IEndpointCapabilitiesSummary {
  pcm: string;
  badges: string[];
}

export const voiceEndpointKindLabel = (
  kind: TVoiceEndpointKind,
  translate: (key: string) => string,
): string => translate(`voice.pages.devices.kinds.${kind}`);

export const voiceEndpointKindFilterOptions = (
  translate: (key: string) => string,
): IVoiceSelectOption[] =>
  VOICE_ENDPOINT_KIND_FILTERS.map(value => ({
    value,
    name: value === 'all'
      ? translate('voice.pages.devices.bulk.allKinds')
      : voiceEndpointKindLabel(value, translate),
  }));

export const filterEndpointsByKind = <T extends { deviceKind: TVoiceEndpointKind }>(
  endpoints: readonly T[],
  kind: TVoiceEndpointKindFilter,
): T[] => (kind === 'all' ? [...endpoints] : endpoints.filter(endpoint => endpoint.deviceKind === kind));

const hasSectionKeys = (value: unknown): boolean =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length > 0;

export const profileOverrideSections = (
  overrides: IVoiceProfileOverrides | null | undefined,
): Array<'asr' | 'tts' | 'llm' | 'vad' | 'historyTurns'> => {
  if (!overrides) return [];
  const sections: Array<'asr' | 'tts' | 'llm' | 'vad' | 'historyTurns'> = [];
  if (hasSectionKeys(overrides.asr)) sections.push('asr');
  if (hasSectionKeys(overrides.tts)) sections.push('tts');
  if (hasSectionKeys(overrides.llm)) sections.push('llm');
  if (hasSectionKeys(overrides.vad)) sections.push('vad');
  if (typeof overrides.historyTurns === 'number') sections.push('historyTurns');
  return sections;
};

export const hasProfileOverrides = (overrides: IVoiceProfileOverrides | null | undefined): boolean =>
  profileOverrideSections(overrides).length > 0;

export const profileOverrideBadges = (
  overrides: IVoiceProfileOverrides | null | undefined,
  translate: (key: string) => string,
): string[] =>
  profileOverrideSections(overrides).map(section =>
    translate(`voice.pages.devices.summary.sections.${section}`));

export const formatProfileOverridesSummary = (
  overrides: IVoiceProfileOverrides | null | undefined,
  translate: (key: string, params?: Record<string, unknown>) => string,
): string => {
  if (!hasProfileOverrides(overrides)) {
    return translate('voice.pages.devices.summary.inheritAll');
  }
  const tts = overrides?.tts;
  if (!hasSectionKeys(tts)) {
    return translate('voice.pages.devices.summary.inheritTts');
  }
  const primary = [tts?.provider, tts?.model, tts?.voice].filter((value): value is string => Boolean(value));
  const extras: string[] = [];
  if (typeof tts?.sampleRate === 'number') extras.push(String(tts.sampleRate));
  if (tts?.output) {
    extras.push(translate('voice.pages.devices.summary.output', {
      output: translate(`voice.pages.devices.outputs.${tts.output}`),
    }));
  }
  const parts = [
    ...(primary.length ? [primary.join(' / ')] : []),
    ...extras,
  ];
  if (!parts.length) return translate('voice.pages.devices.summary.inheritTts');
  return translate('voice.pages.devices.summary.tts', { details: parts.join(' · ') });
};

export const formatEndpointCapabilities = (
  capabilities: IVoiceCapabilities,
  translate: (key: string, params?: Record<string, unknown>) => string,
): string => {
  const rates = capabilities.audio.output.sampleRates;
  if (!rates.length) return '';
  return translate('voice.pages.devices.endpoint.capabilities', { rates: rates.join(', ') });
};

export const endpointCapabilityBadges = (
  capabilities: IVoiceCapabilities,
  translate: (key: string) => string,
): string[] => {
  const badges: string[] = [];
  if (capabilities.tts.local) badges.push(translate('voice.pages.devices.endpoint.badges.localTts'));
  if (capabilities.wakeWord && (capabilities.wakeWord.local || (capabilities.wakeWord.phrases?.length ?? 0) > 0)) {
    badges.push(translate('voice.pages.devices.endpoint.badges.wakeWord'));
  }
  if (capabilities.display?.text) badges.push(translate('voice.pages.devices.endpoint.badges.display'));
  return badges;
};

export const voiceTtsProviderDefaults = (provider: TVoiceTtsProvider): IVoiceTtsProviderDefaults =>
  VOICE_TTS_PROVIDER_DEFAULTS[provider];

export const applyVoiceTtsProviderDefaults = (
  current: IVoiceTtsOverrideForm,
  provider: TVoiceTtsProvider,
): IVoiceTtsOverrideForm => {
  const defaults = voiceTtsProviderDefaults(provider);
  return {
    ...current,
    provider,
    url: resolveProviderUrl(current.url, defaults.url, VOICE_TTS_KNOWN_URLS),
    model: defaults.model,
    voice: defaults.voice,
    sampleRate: defaults.sampleRate,
  };
};

const VOICE_TTS_VOICES: Record<TVoiceTtsProvider, readonly { voice: string; gender?: 'male' | 'female' }[]> = {
  sherpa: [
    { voice: 'dmitri', gender: 'male' },
    { voice: 'irina', gender: 'female' },
    { voice: 'denis', gender: 'male' },
    { voice: 'ruslan', gender: 'male' },
  ],
  openai: [
    { voice: 'alloy' },
    { voice: 'nova' },
    { voice: 'echo' },
    { voice: 'fable' },
    { voice: 'onyx' },
    { voice: 'shimmer' },
  ],
  gigaedge: [
    { voice: 'ru-giga-f01', gender: 'female' },
    { voice: 'ru-giga-m01', gender: 'male' },
  ],
};

const VOICE_TTS_MODELS: Record<TVoiceTtsProvider, readonly string[]> = {
  sherpa: ['dmitri', 'irina', 'denis', 'ruslan'].map(voice => `vits-piper-ru_RU-${voice}-medium`),
  openai: ['tts-1', 'tts-1-hd'],
  gigaedge: ['gigaedge-ru'],
};

export const voiceTtsVoiceOptions = (
  provider: TVoiceTtsProvider,
  currentValue: string,
  translate: (key: string, params?: Record<string, unknown>) => string,
): IVoiceSelectOption[] => {
  const items: IVoiceSelectOption[] = VOICE_TTS_VOICES[provider].map(option => ({
    value: option.voice,
    name: option.gender
      ? translate('voice.pages.devices.editor.voiceOption', {
          voice: option.voice,
          gender: translate(`voice.pages.devices.editor.voiceGenders.${option.gender}`),
        })
      : option.voice,
  }));
  const current = currentValue.trim();
  if (current && !items.some(item => item.value === current)) {
    items.push({ value: current, name: current });
  }
  return items;
};

export const voiceTtsModelOptions = (
  provider: TVoiceTtsProvider,
  currentValue: string,
): IVoiceSelectOption[] => {
  const items: IVoiceSelectOption[] = VOICE_TTS_MODELS[provider].map(model => ({
    value: model,
    name: model,
  }));
  const current = currentValue.trim();
  if (current && !items.some(item => item.value === current)) {
    items.push({ value: current, name: current });
  }
  return items;
};

export const buildProfileTtsForm = (
  overrides: IVoiceProfileOverrides | null | undefined,
  defaultTts: IVoiceTtsSettings,
): IVoiceTtsOverrideForm => {
  const tts = overrides?.tts;
  return {
    provider: tts?.provider ?? defaultTts.provider,
    url: tts?.url ?? defaultTts.url,
    model: tts?.model ?? defaultTts.model,
    voice: tts?.voice ?? defaultTts.voice,
    sampleRate: tts?.sampleRate ?? defaultTts.sampleRate,
    output: tts?.output ?? defaultTts.output,
    apiKey: '',
    clearApiKey: false,
  };
};

export const editorProfileApiKey = (overrides: IVoiceProfileOverrides | null | undefined): string => {
  const value: unknown = overrides?.tts?.apiKey;
  return typeof value === 'string' ? value : '';
};

export const editorProfileApiKeyCleared = (overrides: IVoiceProfileOverrides | null | undefined): boolean => {
  const value: unknown = overrides?.tts?.apiKey;
  return value === null;
};

export const shouldShowTtsApiKey = (provider: TVoiceTtsProvider, url: string): boolean =>
  provider === 'openai' && !isLocalProviderUrl(url);

export const voiceDeviceErrorKey = (code: string | undefined): string | undefined =>
  code ? VOICE_DEVICE_ERROR_KEYS[code] : undefined;

export const voiceDeviceErrorMessage = (
  error: unknown,
  translate: (key: string) => string,
  fallback: string,
): string => {
  if (typeof error === 'object' && error !== null) {
    const record = error as { code?: unknown; message?: unknown };
    const key = typeof record.code === 'string' ? voiceDeviceErrorKey(record.code) : undefined;
    if (key) return translate(key);
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
  }
  return fallback;
};

export const formatVoiceDeviceTimestamp = (value: string, locale?: string): string => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return date.toISOString();
  }
};
