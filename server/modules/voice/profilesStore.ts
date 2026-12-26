import { randomUUID } from 'node:crypto';

import {
  DEFAULT_VOICE_SETTINGS,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import type {
  IVoiceCapabilities,
  IVoiceHelloMessage,
  TVoiceEndpointKind,
} from '@root/shared/voiceProtocol.ts';
import {
  VOICE_ENDPOINT_ID_MAX_LENGTH,
  VOICE_ENDPOINT_ID_PATTERN,
  VOICE_PROFILE_NAME_MAX_LENGTH,
  mergeVoiceSettings,
  normalizeProfileOverrides,
  normalizeVoiceProfileInput,
  validateProfileOverrides,
  voiceEndpointId,
  type IVoiceEndpoint,
  type IVoiceProfile,
  type IVoiceProfileOverrides,
} from '@root/shared/voiceProfiles.ts';

export interface IVoiceProfilesBackend {
  get<T>(key: string, defaultValue?: T): T | undefined;
  set(key: string, value: unknown): void;
}

export interface IVoiceProfilesStoreOptions {
  store?: IVoiceProfilesBackend;
  defaultSettings?: () => IVoiceSettings;
}

export interface ICreateVoiceProfileInput {
  name: string;
  overrides?: unknown;
}

export interface IUpdateVoiceProfileInput {
  name?: unknown;
  overrides?: unknown;
}

export interface IUpdateVoiceEndpointInput {
  profileId?: unknown;
  name?: unknown;
}

export interface IAssignVoiceProfileInput {
  profileId: unknown;
  endpointIds?: unknown;
  deviceKind?: unknown;
  model?: unknown;
}

export interface IAssignVoiceProfileResult {
  updated: number;
  endpoints: IVoiceEndpoint[];
}

export interface IVoiceProfilesStore {
  listProfiles(): IVoiceProfile[];
  getProfile(id: string): IVoiceProfile | undefined;
  createProfile(input: ICreateVoiceProfileInput): IVoiceProfile;
  updateProfile(id: string, input: IUpdateVoiceProfileInput): IVoiceProfile;
  deleteProfile(id: string): void;
  listEndpoints(): IVoiceEndpoint[];
  getEndpoint(id: string): IVoiceEndpoint | undefined;
  upsertEndpoint(hello: IVoiceHelloMessage): IVoiceEndpoint;
  setEndpointProfile(endpointId: string, profileId: string | null): IVoiceEndpoint;
  updateEndpoint(endpointId: string, input: IUpdateVoiceEndpointInput): IVoiceEndpoint;
  assignProfile(input: IAssignVoiceProfileInput): IAssignVoiceProfileResult;
  deleteEndpoint(id: string): void;
  resolveSettings(
    endpoint: IVoiceEndpoint | string | null | undefined,
    defaultSettings: IVoiceSettings,
  ): IVoiceSettings;
}

export class VoiceProfileError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.name = 'VoiceProfileError';
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ENDPOINT_KINDS: readonly TVoiceEndpointKind[] = ['esp32', 'android', 'usb', 'web', 'custom'];
const PROFILE_ID_PATTERN = /^[a-z0-9._-]+$/;
const PROFILE_KEY = 'profiles';
const ENDPOINT_KEY = 'endpoints';

const createMemoryBackend = (): IVoiceProfilesBackend => {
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

const cloneProfile = (profile: IVoiceProfile): IVoiceProfile =>
  structuredClone(profile);

const cloneEndpoint = (endpoint: IVoiceEndpoint): IVoiceEndpoint =>
  structuredClone(endpoint);

const generateProfileId = (name: string, existing: readonly IVoiceProfile[]): string => {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'profile';
  const ids = new Set(existing.map(profile => profile.id));
  if (!ids.has(base)) return base;
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!ids.has(candidate)) return candidate;
  }
  return `profile-${randomUUID().slice(0, 8)}`;
};

const validateProfileName = (value: unknown): string => {
  if (typeof value !== 'string') {
    throw new VoiceProfileError(400, 'name must be a string', 'INVALID_PROFILE');
  }
  const name = value.trim();
  if (!name || name.length > VOICE_PROFILE_NAME_MAX_LENGTH) {
    throw new VoiceProfileError(
      400,
      `name must contain 1 to ${VOICE_PROFILE_NAME_MAX_LENGTH} characters`,
      'INVALID_PROFILE',
    );
  }
  return name;
};

const validateProfileId = (id: string): void => {
  if (!PROFILE_ID_PATTERN.test(id)) {
    throw new VoiceProfileError(400, 'invalid profile id', 'INVALID_PROFILE');
  }
};

const validateEndpointId = (id: string): void => {
  if (
    id.length > VOICE_ENDPOINT_ID_MAX_LENGTH
    || !VOICE_ENDPOINT_ID_PATTERN.test(id)
  ) {
    throw new VoiceProfileError(400, 'invalid endpoint id', 'INVALID_ENDPOINT');
  }
};

export const createVoiceProfilesStore = ({
  store = createMemoryBackend(),
  defaultSettings = () => DEFAULT_VOICE_SETTINGS,
}: IVoiceProfilesStoreOptions = {}): IVoiceProfilesStore => {
  const readProfiles = (): IVoiceProfile[] => {
    const raw = store.get<unknown>(PROFILE_KEY, []);
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is IVoiceProfile =>
      isRecord(item)
      && typeof item.id === 'string'
      && typeof item.name === 'string'
      && isRecord(item.overrides));
  };

  const writeProfiles = (profiles: IVoiceProfile[]): void => {
    store.set(PROFILE_KEY, profiles);
  };

  const readEndpoints = (): Record<string, IVoiceEndpoint> => {
    const raw = store.get<unknown>(ENDPOINT_KEY, {});
    if (!isRecord(raw)) return {};
    const endpoints: Record<string, IVoiceEndpoint> = {};
    for (const [key, value] of Object.entries(raw)) {
      if (
        isRecord(value)
        && typeof value.id === 'string'
        && typeof value.deviceId === 'string'
        && typeof value.deviceKind === 'string'
        && typeof value.model === 'string'
        && typeof value.name === 'string'
        && isRecord(value.capabilities)
        && (value.profileId === null || typeof value.profileId === 'string')
        && typeof value.firstSeenAt === 'string'
        && typeof value.lastSeenAt === 'string'
      ) {
        endpoints[key] = value as unknown as IVoiceEndpoint;
      }
    }
    return endpoints;
  };

  const writeEndpoints = (endpoints: Record<string, IVoiceEndpoint>): void => {
    store.set(ENDPOINT_KEY, endpoints);
  };

  const findProfile = (id: string): IVoiceProfile | undefined => {
    if (!PROFILE_ID_PATTERN.test(id)) return undefined;
    return readProfiles().find(item => item.id === id);
  };

  const requireEndpoint = (id: string): { endpoints: Record<string, IVoiceEndpoint>; endpoint: IVoiceEndpoint } => {
    validateEndpointId(id);
    const endpoints = readEndpoints();
    const endpoint = endpoints[id];
    if (!endpoint) throw new VoiceProfileError(404, `endpoint not found: ${id}`, 'ENDPOINT_NOT_FOUND');
    return { endpoints, endpoint };
  };

  const validateOverridesForCurrentDefaults = (overrides: unknown): IVoiceProfileOverrides => {
    const error = validateProfileOverrides(overrides, defaultSettings());
    if (error) throw new VoiceProfileError(400, error, 'INVALID_PROFILE');
    return normalizeProfileOverrides(overrides);
  };

  const listProfiles = (): IVoiceProfile[] =>
    readProfiles().map(cloneProfile).sort((left, right) => left.id.localeCompare(right.id));

  const getProfile = (id: string): IVoiceProfile | undefined => {
    const profile = findProfile(id);
    return profile ? cloneProfile(profile) : undefined;
  };

  const createProfile = (input: ICreateVoiceProfileInput): IVoiceProfile => {
    const normalized = normalizeVoiceProfileInput(input, defaultSettings());
    if (!normalized.ok) {
      throw new VoiceProfileError(400, normalized.error, 'INVALID_PROFILE');
    }
    const profiles = readProfiles();
    const profile: IVoiceProfile = {
      id: generateProfileId(normalized.profile.name, profiles),
      name: normalized.profile.name,
      overrides: normalized.profile.overrides,
    };
    writeProfiles([...profiles, profile]);
    return cloneProfile(profile);
  };

  const updateProfile = (id: string, input: IUpdateVoiceProfileInput): IVoiceProfile => {
    validateProfileId(id);
    const profiles = readProfiles();
    const index = profiles.findIndex(item => item.id === id);
    if (index < 0) throw new VoiceProfileError(404, `profile not found: ${id}`, 'PROFILE_NOT_FOUND');
    const current = profiles[index]!;
    const nextName = input.name === undefined ? current.name : validateProfileName(input.name);
    const nextOverrides = input.overrides === undefined
      ? current.overrides
      : validateOverridesForCurrentDefaults(input.overrides);
    const updated: IVoiceProfile = {
      id,
      name: nextName,
      overrides: nextOverrides,
    };
    const next = [...profiles];
    next[index] = updated;
    writeProfiles(next);
    return cloneProfile(updated);
  };

  const deleteProfile = (id: string): void => {
    validateProfileId(id);
    const profiles = readProfiles();
    if (!profiles.some(item => item.id === id)) {
      throw new VoiceProfileError(404, `profile not found: ${id}`, 'PROFILE_NOT_FOUND');
    }
    const endpoints = readEndpoints();
    const assigned = Object.values(endpoints).filter(endpoint => endpoint.profileId === id);
    if (assigned.length > 0) {
      throw new VoiceProfileError(
        409,
        `profile is assigned to ${assigned.length} endpoint(s)`,
        'PROFILE_IN_USE',
      );
    }
    writeProfiles(profiles.filter(item => item.id !== id));
  };

  const listEndpoints = (): IVoiceEndpoint[] =>
    Object.values(readEndpoints())
      .map(cloneEndpoint)
      .sort((left, right) => left.id.localeCompare(right.id));

  const getEndpoint = (id: string): IVoiceEndpoint | undefined => {
    const endpoint = readEndpoints()[id];
    return endpoint ? cloneEndpoint(endpoint) : undefined;
  };

  const upsertEndpoint = (hello: IVoiceHelloMessage): IVoiceEndpoint => {
    let id: string;
    try {
      id = voiceEndpointId(hello.deviceKind, hello.deviceId);
    } catch (error) {
      throw new VoiceProfileError(
        400,
        error instanceof Error ? error.message : 'invalid endpoint id',
        'INVALID_ENDPOINT',
      );
    }
    validateEndpointId(id);
    const endpoints = readEndpoints();
    const existing = endpoints[id];
    const now = new Date().toISOString();
    const capabilities: IVoiceCapabilities = structuredClone(hello.capabilities);
    capabilities.audio.output.sampleRates = [...new Set(capabilities.audio.output.sampleRates)]
      .sort((left, right) => left - right);
    const endpoint: IVoiceEndpoint = {
      id,
      deviceId: hello.deviceId,
      deviceKind: hello.deviceKind,
      model: hello.model,
      name: hello.name ?? existing?.name ?? id,
      ...(hello.firmware !== undefined
        ? { firmware: hello.firmware }
        : existing?.firmware !== undefined
          ? { firmware: existing.firmware }
          : {}),
      capabilities,
      profileId: existing?.profileId ?? null,
      firstSeenAt: existing?.firstSeenAt ?? now,
      lastSeenAt: now,
    };
    endpoints[id] = endpoint;
    writeEndpoints(endpoints);
    return cloneEndpoint(endpoint);
  };

  const setEndpointProfile = (endpointId: string, profileId: string | null): IVoiceEndpoint => {
    const { endpoints, endpoint } = requireEndpoint(endpointId);
    if (profileId !== null) {
      if (typeof profileId !== 'string') {
        throw new VoiceProfileError(400, 'profileId must be a string or null', 'INVALID_ENDPOINT');
      }
      if (!findProfile(profileId)) {
        throw new VoiceProfileError(404, `profile not found: ${profileId}`, 'PROFILE_NOT_FOUND');
      }
    }
    const updated: IVoiceEndpoint = { ...endpoint, profileId };
    endpoints[endpointId] = updated;
    writeEndpoints(endpoints);
    return cloneEndpoint(updated);
  };

  const updateEndpoint = (endpointId: string, input: IUpdateVoiceEndpointInput): IVoiceEndpoint => {
    const { endpoints, endpoint } = requireEndpoint(endpointId);
    if (input.profileId === undefined && input.name === undefined) {
      throw new VoiceProfileError(400, 'profileId or name is required', 'INVALID_ENDPOINT');
    }
    let nextProfileId = endpoint.profileId;
    if (input.profileId !== undefined) {
      if (input.profileId !== null && typeof input.profileId !== 'string') {
        throw new VoiceProfileError(400, 'profileId must be a string or null', 'INVALID_ENDPOINT');
      }
      if (input.profileId !== null && !findProfile(input.profileId)) {
        throw new VoiceProfileError(404, `profile not found: ${input.profileId}`, 'PROFILE_NOT_FOUND');
      }
      nextProfileId = input.profileId;
    }
    let nextName = endpoint.name;
    if (input.name !== undefined) {
      if (typeof input.name !== 'string') {
        throw new VoiceProfileError(400, 'name must be a string', 'INVALID_ENDPOINT');
      }
      const trimmed = input.name.trim();
      if (!trimmed || trimmed.length > 128) {
        throw new VoiceProfileError(400, 'name must contain 1 to 128 characters', 'INVALID_ENDPOINT');
      }
      nextName = trimmed;
    }
    const updated: IVoiceEndpoint = { ...endpoint, profileId: nextProfileId, name: nextName };
    endpoints[endpointId] = updated;
    writeEndpoints(endpoints);
    return cloneEndpoint(updated);
  };

  const assignProfile = (input: IAssignVoiceProfileInput): IAssignVoiceProfileResult => {
    let profileId: string | null;
    if (input.profileId === null) {
      profileId = null;
    } else if (typeof input.profileId === 'string') {
      if (!findProfile(input.profileId)) {
        throw new VoiceProfileError(404, `profile not found: ${input.profileId}`, 'PROFILE_NOT_FOUND');
      }
      profileId = input.profileId;
    } else {
      throw new VoiceProfileError(400, 'profileId must be a string or null', 'INVALID_ASSIGN');
    }
    let endpointIds: Set<string> | undefined;
    if (input.endpointIds !== undefined) {
      if (!Array.isArray(input.endpointIds) || input.endpointIds.some(item => typeof item !== 'string')) {
        throw new VoiceProfileError(400, 'endpointIds must be an array of strings', 'INVALID_ASSIGN');
      }
      endpointIds = new Set(input.endpointIds as string[]);
    }
    let deviceKind: TVoiceEndpointKind | undefined;
    if (input.deviceKind !== undefined) {
      if (typeof input.deviceKind !== 'string' || !(ENDPOINT_KINDS as readonly string[]).includes(input.deviceKind)) {
        throw new VoiceProfileError(400, `deviceKind must be one of: ${ENDPOINT_KINDS.join(', ')}`, 'INVALID_ASSIGN');
      }
      deviceKind = input.deviceKind as TVoiceEndpointKind;
    }
    let model: string | undefined;
    if (input.model !== undefined) {
      if (typeof input.model !== 'string' || !input.model.trim()) {
        throw new VoiceProfileError(400, 'model must be a non-empty string', 'INVALID_ASSIGN');
      }
      model = input.model.trim();
    }
    const endpoints = readEndpoints();
    const updatedEndpoints: IVoiceEndpoint[] = [];
    for (const [id, endpoint] of Object.entries(endpoints)) {
      if (endpointIds && !endpointIds.has(id)) continue;
      if (deviceKind && endpoint.deviceKind !== deviceKind) continue;
      if (model && endpoint.model !== model) continue;
      const updated: IVoiceEndpoint = { ...endpoint, profileId };
      endpoints[id] = updated;
      updatedEndpoints.push(updated);
    }
    if (updatedEndpoints.length > 0) writeEndpoints(endpoints);
    updatedEndpoints.sort((left, right) => left.id.localeCompare(right.id));
    return {
      updated: updatedEndpoints.length,
      endpoints: updatedEndpoints.map(cloneEndpoint),
    };
  };

  const deleteEndpoint = (id: string): void => {
    const { endpoints } = requireEndpoint(id);
    delete endpoints[id];
    writeEndpoints(endpoints);
  };

  const resolveSettings = (
    endpoint: IVoiceEndpoint | string | null | undefined,
    defaultSettings: IVoiceSettings,
  ): IVoiceSettings => {
    const resolvedEndpoint = typeof endpoint === 'string' ? getEndpoint(endpoint) : endpoint;
    if (!resolvedEndpoint?.profileId) return normalizeVoiceSettingsSafe(defaultSettings);
    const profile = findProfile(resolvedEndpoint.profileId);
    if (!profile) return normalizeVoiceSettingsSafe(defaultSettings);
    return mergeVoiceSettings(defaultSettings, profile.overrides);
  };

  return {
    listProfiles,
    getProfile,
    createProfile,
    updateProfile,
    deleteProfile,
    listEndpoints,
    getEndpoint,
    upsertEndpoint,
    setEndpointProfile,
    updateEndpoint,
    assignProfile,
    deleteEndpoint,
    resolveSettings,
  };
};

const normalizeVoiceSettingsSafe = (settings: IVoiceSettings): IVoiceSettings =>
  mergeVoiceSettings(settings, {});
