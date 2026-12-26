export type TVoiceTraceStage =
  | 'session'
  | 'input'
  | 'vad'
  | 'asr'
  | 'llm'
  | 'tool'
  | 'tts'
  | 'output'
  | 'error'
  | 'system';

export interface IVoiceTraceDraft {
  turnId?: string;
  stage: TVoiceTraceStage;
  event: string;
  durationMs?: number;
  text?: string;
  bytes?: number;
  data?: Record<string, unknown>;
}

export type TVoiceTraceCallback = (draft: IVoiceTraceDraft) => void;

export interface IVoiceTraceInput extends IVoiceTraceDraft {
  sessionId: string;
  endpointId: string;
  endpointName?: string;
  model?: string;
}

export interface IVoiceTraceEvent extends IVoiceTraceInput {
  id: number;
  at: number;
}

export interface IVoiceTraceQuery {
  afterId?: number;
  limit?: number;
  sessionId?: string;
  endpointId?: string;
}

export interface IVoiceTraceResponse {
  events: IVoiceTraceEvent[];
  total: number;
  latestId: number;
}
