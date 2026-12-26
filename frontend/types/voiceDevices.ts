import type {
  IVoiceEndpoint,
  IVoiceProfile,
  IVoiceProfileOverrides,
  IVoiceActiveSession,
} from '@root/shared/voiceProfiles.ts';
import type { TVoiceEndpointKind } from '@root/shared/voiceProtocol.ts';
import type {
  IVoiceSettings,
  TVoiceTtsOutput,
  TVoiceTtsProvider,
} from '@root/shared/voiceSettings.ts';

export interface IVoiceProfilesResponse {
  profiles: IVoiceProfile[];
  endpoints: IVoiceEndpoint[];
  activeSessions: IVoiceActiveSession[];
  defaultSettings: IVoiceSettings;
}

export interface IVoiceEndpointsResponse {
  endpoints: IVoiceEndpoint[];
  activeSessions: IVoiceActiveSession[];
}

export interface IVoiceProfileResponse {
  profile: IVoiceProfile;
}

export interface IVoiceEndpointResponse {
  endpoint: IVoiceEndpoint;
}

export interface IVoiceAssignResponse {
  updated: number;
  endpoints: IVoiceEndpoint[];
}

export interface IVoiceOkResponse {
  ok: boolean;
}

export interface IVoiceTtsOverridePayload {
  provider?: TVoiceTtsProvider;
  url?: string;
  model?: string;
  voice?: string;
  sampleRate?: number;
  output?: TVoiceTtsOutput;
  apiKey?: string | null;
}

export interface IVoiceProfileOverridesPayload {
  asr?: IVoiceProfileOverrides['asr'];
  tts?: IVoiceTtsOverridePayload;
  llm?: IVoiceProfileOverrides['llm'];
  vad?: IVoiceProfileOverrides['vad'];
  historyTurns?: number;
}

export interface IVoiceProfilePayload {
  name: string;
  overrides: IVoiceProfileOverridesPayload;
}

export interface IVoiceEndpointUpdatePayload {
  profileId?: string | null;
  name?: string;
}

export interface IVoiceAssignPayload {
  profileId: string | null;
  endpointIds?: string[];
  deviceKind?: TVoiceEndpointKind;
  model?: string;
}

export interface IVoiceTtsOverrideForm {
  provider: TVoiceTtsProvider;
  url: string;
  model: string;
  voice: string;
  sampleRate: number;
  output: TVoiceTtsOutput;
  apiKey: string;
  clearApiKey: boolean;
}
