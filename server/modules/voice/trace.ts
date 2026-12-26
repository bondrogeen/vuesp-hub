import type {
  IVoiceTraceEvent,
  IVoiceTraceInput,
  IVoiceTraceQuery,
  IVoiceTraceResponse,
} from '@root/shared/voiceTrace.ts';

export type TVoiceTraceSink = (event: IVoiceTraceEvent) => void;

export interface IVoiceTraceStore {
  push(input: IVoiceTraceInput): IVoiceTraceEvent;
  list(query?: IVoiceTraceQuery): IVoiceTraceResponse;
  clear(): void;
}

export interface IVoiceTraceStoreOptions {
  maxEvents?: number;
  sink?: TVoiceTraceSink;
}

const DEFAULT_MAX_EVENTS = 500;
const MAX_EVENT_LENGTH = 160;
const MAX_ID_LENGTH = 256;
const MAX_TEXT_LENGTH = 4000;
const MAX_DATA_STRING_LENGTH = 1000;
const MAX_DATA_DEPTH = 5;
const MAX_DATA_KEYS = 40;
const MAX_DATA_ARRAY = 40;
const SENSITIVE_KEY_PATTERN = /api[-_]?key|token|secret|authorization|password/i;

const truncate = (value: string, limit: number): string =>
  value.length > limit ? `${value.slice(0, limit)}…` : value;

const sanitizeData = (value: unknown, depth: number): unknown => {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return truncate(value, MAX_DATA_STRING_LENGTH);
  if (value === undefined) return undefined;
  if (depth >= MAX_DATA_DEPTH) return '[truncated]';
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_DATA_ARRAY)
      .map(item => sanitizeData(item, depth + 1))
      .filter(item => item !== undefined);
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {};
    let count = 0;
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      if (count >= MAX_DATA_KEYS) break;
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        result[key] = '[redacted]';
        count += 1;
        continue;
      }
      const sanitized = sanitizeData(nested, depth + 1);
      if (sanitized === undefined) continue;
      result[key] = sanitized;
      count += 1;
    }
    return result;
  }
  return String(value);
};

const sanitizeRecord = (value: Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
  if (!value) return undefined;
  const sanitized = sanitizeData(value, 0);
  return typeof sanitized === 'object' && sanitized !== null && !Array.isArray(sanitized)
    ? sanitized as Record<string, unknown>
    : undefined;
};

const cloneData = (value: Record<string, unknown> | undefined): Record<string, unknown> | undefined => {
  if (!value) return undefined;
  try {
    return structuredClone(value);
  } catch {
    return sanitizeRecord(value);
  }
};

const readOptionalNumber = (value: number | undefined, integer = false): number | undefined => {
  if (value === undefined || !Number.isFinite(value)) return undefined;
  const normalized = Math.max(0, value);
  return integer ? Math.round(normalized) : Math.round(normalized * 1000) / 1000;
};

const cloneEvent = (event: IVoiceTraceEvent): IVoiceTraceEvent => {
  const data = cloneData(event.data);
  return {
    ...event,
    ...(data !== undefined ? { data } : {}),
  };
};

/**
 * In-memory ring buffer for voice pipeline diagnostics. Events receive
 * monotonically increasing ids and timestamps; payloads are bounded and
 * sensitive keys are redacted before storage.
 */
export const createVoiceTraceStore = ({
  maxEvents = DEFAULT_MAX_EVENTS,
  sink,
}: IVoiceTraceStoreOptions = {}): IVoiceTraceStore => {
  const capacity = Number.isFinite(maxEvents) ? Math.max(1, Math.floor(maxEvents)) : DEFAULT_MAX_EVENTS;
  let events: IVoiceTraceEvent[] = [];
  let nextId = 0;

  const push = (input: IVoiceTraceInput): IVoiceTraceEvent => {
    nextId += 1;
    const durationMs = readOptionalNumber(input.durationMs);
    const bytes = readOptionalNumber(input.bytes, true);
    const data = sanitizeRecord(input.data);
    const event: IVoiceTraceEvent = {
      id: nextId,
      at: Date.now(),
      sessionId: truncate(String(input.sessionId), MAX_ID_LENGTH),
      endpointId: truncate(String(input.endpointId), MAX_ID_LENGTH),
      stage: input.stage,
      event: truncate(String(input.event), MAX_EVENT_LENGTH),
      ...(input.endpointName !== undefined
        ? { endpointName: truncate(String(input.endpointName), MAX_ID_LENGTH) }
        : {}),
      ...(input.model !== undefined ? { model: truncate(String(input.model), MAX_ID_LENGTH) } : {}),
      ...(input.turnId !== undefined
        ? { turnId: truncate(String(input.turnId), MAX_ID_LENGTH) }
        : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(input.text !== undefined ? { text: truncate(String(input.text), MAX_TEXT_LENGTH) } : {}),
      ...(bytes !== undefined ? { bytes } : {}),
      ...(data !== undefined ? { data } : {}),
    };
    events.push(event);
    if (events.length > capacity) events = events.slice(events.length - capacity);
    if (sink) {
      try {
        sink(cloneEvent(event));
      } catch {
        // Diagnostics sinks must never break the voice pipeline.
      }
    }
    return cloneEvent(event);
  };

  const list = (query: IVoiceTraceQuery = {}): IVoiceTraceResponse => {
    const { afterId, limit, sessionId, endpointId } = query;
    const filtered = events.filter(event => {
      if (afterId !== undefined && event.id <= afterId) return false;
      if (sessionId !== undefined && event.sessionId !== sessionId) return false;
      if (endpointId !== undefined && event.endpointId !== endpointId) return false;
      return true;
    });
    const total = filtered.length;
    const max = limit !== undefined && Number.isFinite(limit)
      ? Math.max(0, Math.floor(limit))
      : filtered.length;
    const selected = afterId !== undefined
      ? filtered.slice(0, max)
      : max >= filtered.length ? filtered : filtered.slice(filtered.length - max);
    return {
      events: selected.map(cloneEvent),
      total,
      latestId: events.length ? events[events.length - 1]!.id : 0,
    };
  };

  return {
    push,
    list,
    clear: () => {
      events = [];
    },
  };
};
