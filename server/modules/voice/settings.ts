import {
  DEFAULT_VOICE_SETTINGS,
  normalizeVoiceSettings,
  toPublicVoiceSettings,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';

export const VOICE_SETTINGS_KEY = 'voice';

export interface IVoiceSettingsBackend {
  get<T>(key: string, defaultValue?: T): T | undefined;
  set(key: string, value: unknown): void;
}

export interface IVoiceSettingsFacade {
  get(): IVoiceSettings;
  getPublic(): IVoiceSettings;
  save(input: unknown): IVoiceSettings;
}

const createMemoryBackend = (): IVoiceSettingsBackend => {
  const values = new Map<string, unknown>();
  return {
    get<T>(key: string, defaultValue?: T): T | undefined {
      const value = values.get(key);
      return value === undefined ? defaultValue : value as T;
    },
    set(key: string, value: unknown): void {
      values.set(key, value);
    },
  };
};

const cloneDefaults = (): IVoiceSettings => normalizeVoiceSettings(DEFAULT_VOICE_SETTINGS);

/**
 * Voice settings facade over a key/value settings store. Without a store it
 * keeps settings in memory (tests and desktop defaults).
 */
export const createVoiceSettings = (
  { store }: { store?: IVoiceSettingsBackend } = {},
): IVoiceSettingsFacade => {
  const backend = store ?? createMemoryBackend();

  const get = (): IVoiceSettings =>
    normalizeVoiceSettings(backend.get<unknown>(VOICE_SETTINGS_KEY) ?? cloneDefaults());

  return {
    get,
    getPublic: () => toPublicVoiceSettings(get()),
    save: input => {
      const normalized = normalizeVoiceSettings(input, get());
      backend.set(VOICE_SETTINGS_KEY, normalized);
      return toPublicVoiceSettings(normalized);
    },
  };
};
