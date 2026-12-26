import type { IVoiceTraceEvent, TVoiceTraceStage } from '@root/shared/voiceTrace.ts';
import type {
  IVoiceTraceSessionGroup,
  IVoiceTraceTurnGroup,
} from '@/types/voiceTrace.ts';

export const VOICE_TRACE_STAGE_CLASSES: Record<TVoiceTraceStage, string> = {
  session: 'bg-slate-500/10 text-slate-600 dark:text-slate-300',
  input: 'bg-cyan-main/10 text-cyan-main',
  vad: 'bg-sky-500/10 text-sky-600 dark:text-sky-300',
  asr: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300',
  llm: 'bg-violet-500/10 text-violet-600 dark:text-violet-300',
  tool: 'bg-amber-500/10 text-amber-600 dark:text-amber-300',
  tts: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
  output: 'bg-blue-500/10 text-blue-600 dark:text-blue-300',
  error: 'bg-red-500/10 text-red-600 dark:text-red-300',
  system: 'bg-gray-500/10 text-gray-600 dark:text-gray-300',
};

const pad = (value: number, size: number): string => String(value).padStart(size, '0');

export const formatVoiceTraceTime = (timestamp: number): string => {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '--:--:--.---';
  return `${pad(date.getHours(), 2)}:${pad(date.getMinutes(), 2)}:${pad(date.getSeconds(), 2)}.${pad(date.getMilliseconds(), 3)}`;
};

export const formatVoiceTraceDuration = (durationMs: number | undefined): string => {
  if (durationMs === undefined || !Number.isFinite(durationMs)) return '';
  if (durationMs < 1_000) return `${Math.round(durationMs)} ms`;
  return `${(durationMs / 1_000).toFixed(2)} s`;
};

export const formatVoiceTraceBytes = (bytes: number | undefined): string => {
  if (bytes === undefined || !Number.isFinite(bytes)) return '';
  if (bytes < 1_024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1_024 * 1_024) return `${(bytes / 1_024).toFixed(1)} KB`;
  return `${(bytes / (1_024 * 1_024)).toFixed(2)} MB`;
};

export const prettyVoiceTraceData = (data: Record<string, unknown>): string => {
  try {
    return JSON.stringify(data, null, 2);
  } catch {
    return String(data);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Groups trace events into sessions and turn blocks while preserving the
 * order in which sessions and turns first appeared.
 */
export const groupVoiceTraceEvents = (
  events: readonly IVoiceTraceEvent[],
): IVoiceTraceSessionGroup[] => {
  const sessions = new Map<string, IVoiceTraceSessionGroup>();
  const sessionTurns = new Map<string, Map<string, IVoiceTraceTurnGroup>>();

  for (const event of events) {
    let session = sessions.get(event.sessionId);
    if (!session) {
      session = {
        sessionId: event.sessionId,
        endpointId: event.endpointId,
        ...(event.endpointName !== undefined ? { endpointName: event.endpointName } : {}),
        ...(event.model !== undefined ? { model: event.model } : {}),
        turns: [],
      };
      sessions.set(event.sessionId, session);
      sessionTurns.set(event.sessionId, new Map());
    }
    if (!session.endpointName && event.endpointName) session.endpointName = event.endpointName;
    if (!session.model && event.model) session.model = event.model;
    if (event.stage === 'session' && event.event === 'hello' && isRecord(event.data)) {
      if (typeof event.data.profileId === 'string') session.profileId = event.data.profileId;
      if (typeof event.data.profileName === 'string') session.profileName = event.data.profileName;
    }

    const key = event.turnId ?? (event.event === 'close' ? '__close' : '__session');
    const turns = sessionTurns.get(event.sessionId)!;
    let turn = turns.get(key);
    if (!turn) {
      turn = { key, turnId: event.turnId ?? null, events: [] };
      turns.set(key, turn);
      session.turns.push(turn);
    }
    turn.events.push(event);
  }

  return [...sessions.values()];
};
