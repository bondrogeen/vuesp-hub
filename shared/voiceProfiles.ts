import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_ASR_DICTIONARY_MAX_LENGTH,
  isValidKeepAlive,
  normalizeVoiceSettings,
  parseHeaderObject,
  parseJsonObject,
  validateVoiceSettingsInput,
  type IVoiceAsrSettings,
  type IVoiceLlmSettings,
  type IVoiceSettings,
  type IVoiceTtsSettings,
  type IVoiceVadSettings,
  type TVoiceTtsOutput,
} from './voiceSettings.ts';
import type { IVoiceCapabilities, TVoiceEndpointKind } from './voiceProtocol.ts';

export interface IVoiceProfileOverrides {
  asr?: Partial<IVoiceAsrSettings>;
  tts?: Partial<IVoiceTtsSettings>;
  llm?: Partial<IVoiceLlmSettings>;
  vad?: Partial<IVoiceVadSettings>;
  historyTurns?: number;
}

export interface IVoiceProfile {
  id: string;
  name: string;
  overrides: IVoiceProfileOverrides;
}

export interface IVoiceEndpoint {
  /** `${deviceKind}:${deviceId}` — valid URL path segment. */
  id: string;
  deviceId: string;
  deviceKind: TVoiceEndpointKind;
  model: string;
  name: string;
  firmware?: string;
  capabilities: IVoiceCapabilities;
  /** null = default hub voice settings. */
  profileId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface IVoiceActiveSession {
  sessionId: string;
  endpointId: string;
  deviceId: string;
  deviceKind: TVoiceEndpointKind;
  model: string;
  name: string;
  profileId: string | null;
  profileName: string;
  ttsOutput: TVoiceTtsOutput;
  connectedAt: string;
}

export const VOICE_PROFILE_NAME_MAX_LENGTH = 64;
export const VOICE_ENDPOINT_ID_MAX_LENGTH = 160;
export const VOICE_ENDPOINT_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;

/**
 * Builds canonical `${deviceKind}:${deviceId}` endpoint id. Clients may already
 * prefix `deviceId` with the kind (`esp32:...`, `android:...`, `web:<uuid>`);
 * in that case the prefix is normalized to lower-case kind instead of doubled.
 */
export const voiceEndpointId = (deviceKind: string, deviceId: string): string => {
  if (typeof deviceKind !== 'string' || !deviceKind.trim()) {
    throw new Error('deviceKind must not be empty');
  }
  if (typeof deviceId !== 'string' || !deviceId.trim()) {
    throw new Error('deviceId must not be empty');
  }
  const kind = deviceKind.trim().toLowerCase();
  const trimmed = deviceId.trim();
  const prefix = `${kind}:`;
  const normalized = trimmed.toLowerCase().startsWith(prefix)
    ? `${prefix}${trimmed.slice(prefix.length)}`
    : `${prefix}${trimmed}`;
  if (normalized.length <= prefix.length) {
    throw new Error('deviceId must not be empty');
  }
  if (normalized.length > VOICE_ENDPOINT_ID_MAX_LENGTH) {
    throw new Error(`endpointId must be at most ${VOICE_ENDPOINT_ID_MAX_LENGTH} characters`);
  }
  if (!VOICE_ENDPOINT_ID_PATTERN.test(normalized)) {
    throw new Error('endpointId must match [A-Za-z0-9._:-]+');
  }
  return normalized;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ASR_KEYS = ['provider', 'url', 'model', 'language', 'apiKey', 'customWords', 'replacements'] as const;
const TTS_KEYS = ['provider', 'url', 'model', 'voice', 'sampleRate', 'output', 'apiKey'] as const;
const LLM_KEYS = [
  'provider', 'url', 'model', 'apiKey', 'systemPrompt', 'temperature', 'toolsEnabled',
  'topP', 'maxTokens', 'numCtx', 'keepAlive', 'extraHeaders', 'extraBody',
] as const;
const VAD_KEYS = ['silenceMs', 'maxUtteranceMs', 'threshold'] as const;
const SECTION_KEYS = ['asr', 'tts', 'llm', 'vad', 'historyTurns'] as const;

const ASR_PROVIDERS = ['sherpa', 'openai'] as const;
const TTS_PROVIDERS = ['sherpa', 'openai', 'gigaedge'] as const;
const LLM_PROVIDERS = ['openai', 'ollama'] as const;
const TTS_OUTPUTS = ['hub', 'client', 'none'] as const;

const isString = (value: unknown): value is string => typeof value === 'string';
const isStringOrNull = (value: unknown): value is string | null => value === null || typeof value === 'string';
const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const checkKnownKeys = (
  value: Record<string, unknown>,
  allowed: readonly string[],
  prefix: string,
): string | undefined => {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) return `${prefix}.${key} is not supported`;
  }
  return undefined;
};

const checkStringField = (
  value: Record<string, unknown>,
  key: string,
  prefix: string,
): string | undefined => {
  if (value[key] !== undefined && !isString(value[key])) return `${prefix}.${key} must be a string`;
  return undefined;
};

const checkApiKeyField = (value: Record<string, unknown>, prefix: string): string | undefined => {
  if (value.apiKey !== undefined && !isStringOrNull(value.apiKey)) {
    return `${prefix}.apiKey must be a string or null`;
  }
  return undefined;
};

const checkAsrOverrides = (value: unknown, prefix: string): string | undefined => {
  if (!isRecord(value)) return `${prefix} must be an object`;
  const unknownError = checkKnownKeys(value, ASR_KEYS, prefix);
  if (unknownError) return unknownError;
  if (value.provider !== undefined) {
    if (!isString(value.provider) || !(ASR_PROVIDERS as readonly string[]).includes(value.provider)) {
      return `${prefix}.provider is invalid`;
    }
  }
  for (const key of ['url', 'model', 'language'] as const) {
    const error = checkStringField(value, key, prefix);
    if (error) return error;
  }
  const apiKeyError = checkApiKeyField(value, prefix);
  if (apiKeyError) return apiKeyError;
  for (const key of ['customWords', 'replacements'] as const) {
    if (value[key] === undefined) continue;
    if (!isString(value[key])) return `${prefix}.${key} must be a string`;
    if ((value[key] as string).length > VOICE_ASR_DICTIONARY_MAX_LENGTH) {
      return `${prefix}.${key} must be at most ${VOICE_ASR_DICTIONARY_MAX_LENGTH} characters`;
    }
  }
  return undefined;
};

const checkTtsOverrides = (value: unknown, prefix: string): string | undefined => {
  if (!isRecord(value)) return `${prefix} must be an object`;
  const unknownError = checkKnownKeys(value, TTS_KEYS, prefix);
  if (unknownError) return unknownError;
  if (value.provider !== undefined) {
    if (!isString(value.provider) || !(TTS_PROVIDERS as readonly string[]).includes(value.provider)) {
      return `${prefix}.provider is invalid`;
    }
  }
  for (const key of ['url', 'model', 'voice'] as const) {
    const error = checkStringField(value, key, prefix);
    if (error) return error;
  }
  if (value.sampleRate !== undefined) {
    if (!isFiniteNumber(value.sampleRate) || value.sampleRate < 8000 || value.sampleRate > 48000) {
      return `${prefix}.sampleRate must be a number 8000..48000`;
    }
  }
  if (value.output !== undefined) {
    if (!isString(value.output) || !(TTS_OUTPUTS as readonly string[]).includes(value.output)) {
      return `${prefix}.output must be hub, client or none`;
    }
  }
  return checkApiKeyField(value, prefix);
};

const checkLlmOverrides = (value: unknown, prefix: string): string | undefined => {
  if (!isRecord(value)) return `${prefix} must be an object`;
  const unknownError = checkKnownKeys(value, LLM_KEYS, prefix);
  if (unknownError) return unknownError;
  if (value.provider !== undefined) {
    if (!isString(value.provider) || !(LLM_PROVIDERS as readonly string[]).includes(value.provider)) {
      return `${prefix}.provider is invalid`;
    }
  }
  for (const key of ['url', 'model', 'systemPrompt'] as const) {
    const error = checkStringField(value, key, prefix);
    if (error) return error;
  }
  if (value.temperature !== undefined) {
    if (!isFiniteNumber(value.temperature) || value.temperature < 0 || value.temperature > 2) {
      return `${prefix}.temperature must be a number 0..2`;
    }
  }
  if (value.toolsEnabled !== undefined && typeof value.toolsEnabled !== 'boolean') {
    return `${prefix}.toolsEnabled must be a boolean`;
  }
  if (value.topP !== undefined) {
    if (!isFiniteNumber(value.topP) || value.topP < 0 || value.topP > 1) {
      return `${prefix}.topP must be a number 0..1`;
    }
  }
  if (value.maxTokens !== undefined) {
    if (!isFiniteNumber(value.maxTokens) || value.maxTokens < 0 || value.maxTokens > 32768) {
      return `${prefix}.maxTokens must be a number 0..32768`;
    }
  }
  if (value.numCtx !== undefined) {
    if (!isFiniteNumber(value.numCtx) || value.numCtx < 0 || value.numCtx > 262144) {
      return `${prefix}.numCtx must be a number 0..262144`;
    }
  }
  if (value.keepAlive !== undefined) {
    if (!isString(value.keepAlive)) return `${prefix}.keepAlive must be a string`;
    const trimmed = value.keepAlive.trim();
    if (trimmed && !isValidKeepAlive(trimmed)) {
      return `${prefix}.keepAlive must be a duration like 5m, 30s, 500ms or -1`;
    }
  }
  if (value.extraHeaders !== undefined) {
    if (!isString(value.extraHeaders)) return `${prefix}.extraHeaders must be a string`;
    const parsed = parseHeaderObject(value.extraHeaders);
    if (!parsed.ok) return `${prefix}.extraHeaders: ${parsed.error}`;
  }
  if (value.extraBody !== undefined) {
    if (!isString(value.extraBody)) return `${prefix}.extraBody must be a string`;
    const parsed = parseJsonObject(value.extraBody);
    if (!parsed.ok) return `${prefix}.extraBody: ${parsed.error}`;
  }
  return checkApiKeyField(value, prefix);
};

const checkVadOverrides = (value: unknown, prefix: string): string | undefined => {
  if (!isRecord(value)) return `${prefix} must be an object`;
  const unknownError = checkKnownKeys(value, VAD_KEYS, prefix);
  if (unknownError) return unknownError;
  if (value.silenceMs !== undefined) {
    if (!isFiniteNumber(value.silenceMs) || value.silenceMs < 200 || value.silenceMs > 5000) {
      return `${prefix}.silenceMs must be a number 200..5000`;
    }
  }
  if (value.maxUtteranceMs !== undefined) {
    if (!isFiniteNumber(value.maxUtteranceMs) || value.maxUtteranceMs < 1000 || value.maxUtteranceMs > 60000) {
      return `${prefix}.maxUtteranceMs must be a number 1000..60000`;
    }
  }
  if (value.threshold !== undefined) {
    if (!isFiniteNumber(value.threshold) || value.threshold < 1 || value.threshold > 5000) {
      return `${prefix}.threshold must be a number 1..5000`;
    }
  }
  return undefined;
};

/** Merges profile overrides over default settings, preserving provider/apiKey rules. */
export const mergeVoiceSettings = (
  defaultSettings: IVoiceSettings,
  overrides: IVoiceProfileOverrides | null | undefined,
): IVoiceSettings => normalizeVoiceSettings(overrides ?? {}, defaultSettings);

/**
 * Validates profile overrides shapes/types and verifies the merged settings pass
 * `validateVoiceSettingsInput`. Returns an error string or undefined.
 */
export const validateProfileOverrides = (
  overrides: unknown,
  defaultSettings: IVoiceSettings = DEFAULT_VOICE_SETTINGS,
): string | undefined => {
  if (overrides === undefined || overrides === null) {
    const merged = mergeVoiceSettings(defaultSettings, {});
    return validateVoiceSettingsInput(merged);
  }
  if (!isRecord(overrides)) return 'overrides must be an object';
  for (const key of Object.keys(overrides)) {
    if (!(SECTION_KEYS as readonly string[]).includes(key)) {
      return `overrides.${key} is not supported`;
    }
  }
  if (overrides.asr !== undefined) {
    const error = checkAsrOverrides(overrides.asr, 'overrides.asr');
    if (error) return error;
  }
  if (overrides.tts !== undefined) {
    const error = checkTtsOverrides(overrides.tts, 'overrides.tts');
    if (error) return error;
  }
  if (overrides.llm !== undefined) {
    const error = checkLlmOverrides(overrides.llm, 'overrides.llm');
    if (error) return error;
  }
  if (overrides.vad !== undefined) {
    const error = checkVadOverrides(overrides.vad, 'overrides.vad');
    if (error) return error;
  }
  if (overrides.historyTurns !== undefined) {
    if (!isFiniteNumber(overrides.historyTurns) || overrides.historyTurns < 0 || overrides.historyTurns > 20) {
      return 'overrides.historyTurns must be a number 0..20';
    }
  }
  const merged = mergeVoiceSettings(defaultSettings, overrides as IVoiceProfileOverrides);
  return validateVoiceSettingsInput(merged);
};

/** Keeps only supported override keys/values (assume validation already passed). */
export const normalizeProfileOverrides = (overrides: unknown): IVoiceProfileOverrides => {
  if (!isRecord(overrides)) return {};
  const result: Record<string, unknown> = {};
  const pickSection = (section: 'asr' | 'tts' | 'llm' | 'vad', allowed: readonly string[]): void => {
    const raw = overrides[section];
    if (!isRecord(raw)) return;
    const picked: Record<string, unknown> = {};
    for (const key of allowed) {
      if (raw[key] !== undefined) picked[key] = raw[key];
    }
    if (Object.keys(picked).length) result[section] = picked;
  };
  pickSection('asr', ASR_KEYS);
  pickSection('tts', TTS_KEYS);
  pickSection('llm', LLM_KEYS);
  pickSection('vad', VAD_KEYS);
  if (isFiniteNumber(overrides.historyTurns)) result.historyTurns = overrides.historyTurns;
  return result as IVoiceProfileOverrides;
};

export type TNormalizeVoiceProfileResult =
  | { ok: true; profile: { name: string; overrides: IVoiceProfileOverrides } }
  | { ok: false; error: string };

export const normalizeVoiceProfileInput = (
  input: unknown,
  defaultSettings: IVoiceSettings = DEFAULT_VOICE_SETTINGS,
): TNormalizeVoiceProfileResult => {
  if (!isRecord(input)) return { ok: false, error: 'profile must be an object' };
  if (!isString(input.name)) return { ok: false, error: 'name must be a string' };
  const name = input.name.trim();
  if (!name || name.length > VOICE_PROFILE_NAME_MAX_LENGTH) {
    return { ok: false, error: `name must contain 1 to ${VOICE_PROFILE_NAME_MAX_LENGTH} characters` };
  }
  const rawOverrides = input.overrides === undefined ? {} : input.overrides;
  const error = validateProfileOverrides(rawOverrides, defaultSettings);
  if (error) return { ok: false, error };
  return {
    ok: true,
    profile: {
      name,
      overrides: normalizeProfileOverrides(rawOverrides),
    },
  };
};
