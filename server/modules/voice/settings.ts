import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_SETTINGS_SCHEMA_VERSION,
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

interface IPersistedVoiceSettings {
  schemaVersion: number;
  settings: IVoiceSettings;
}

const cloneDefaults = (): IVoiceSettings => normalizeVoiceSettings(DEFAULT_VOICE_SETTINGS);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readPersistedSettings = (raw: unknown): IVoiceSettings => {
  if (
    !isRecord(raw)
    || raw.schemaVersion !== VOICE_SETTINGS_SCHEMA_VERSION
    || !isRecord(raw.settings)
  ) {
    return cloneDefaults();
  }
  return normalizeVoiceSettings(raw.settings);
};

/**
 * Voice settings facade over a key/value settings store. Without a store it
 * keeps settings in memory (tests and desktop defaults).
 */
export const createVoiceSettings = (
  { store }: { store?: IVoiceSettingsBackend } = {},
): IVoiceSettingsFacade => {
  const backend = store ?? createMemoryBackend();

  const get = (): IVoiceSettings =>
    readPersistedSettings(backend.get<unknown>(VOICE_SETTINGS_KEY));

  return {
    get,
    getPublic: () => toPublicVoiceSettings(get()),
    save: input => {
      const normalized = normalizeVoiceSettings(input, get());
      const persisted: IPersistedVoiceSettings = {
        schemaVersion: VOICE_SETTINGS_SCHEMA_VERSION,
        settings: normalized,
      };
      backend.set(VOICE_SETTINGS_KEY, persisted);
      return toPublicVoiceSettings(normalized);
    },
  };
};
