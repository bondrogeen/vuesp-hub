import type { IVoiceTraceEvent } from '@root/shared/voiceTrace.ts';

export interface IVoiceTraceTurnGroup {
  key: string;
  turnId: string | null;
  events: IVoiceTraceEvent[];
}

export interface IVoiceTraceSessionGroup {
  sessionId: string;
  endpointId: string;
  endpointName?: string;
  model?: string;
  profileId?: string;
  profileName?: string;
  turns: IVoiceTraceTurnGroup[];
}
