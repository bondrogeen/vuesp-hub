import { Router } from 'express';
import type { Request, Response } from 'express';

import type { IVoiceTraceQuery } from '@root/shared/voiceTrace.ts';
import type { IVoiceTraceStore } from './trace.ts';

export const VOICE_TRACE_MAX_LIMIT = 500;
export const VOICE_TRACE_DEFAULT_LIMIT = 200;

export interface IVoiceTraceRouterOptions {
  store: IVoiceTraceStore;
}

const readStringQuery = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

const readNumberQuery = (value: unknown, min: number): number | undefined => {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return undefined;
  const normalized = Math.floor(parsed);
  return normalized >= min ? normalized : undefined;
};

export const createVoiceTraceRouter = ({ store }: IVoiceTraceRouterOptions) => {
  const router = Router();

  router.get('/', (request: Request, response: Response) => {
    const afterId = readNumberQuery(request.query.afterId, 0);
    const rawLimit = readNumberQuery(request.query.limit, 1);
    const limit = Math.min(rawLimit ?? VOICE_TRACE_DEFAULT_LIMIT, VOICE_TRACE_MAX_LIMIT);
    const sessionId = readStringQuery(request.query.sessionId);
    const endpointId = readStringQuery(request.query.endpointId);
    const query: IVoiceTraceQuery = { limit };
    if (afterId !== undefined) query.afterId = afterId;
    if (sessionId !== undefined) query.sessionId = sessionId;
    if (endpointId !== undefined) query.endpointId = endpointId;
    response.json(store.list(query));
  });

  router.delete('/', (_request: Request, response: Response) => {
    store.clear();
    response.json({ ok: true });
  });

  return router;
};
