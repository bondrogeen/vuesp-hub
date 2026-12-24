import express from 'express';

import type { ScriptRuntime } from '@core/application/scriptRuntime.ts';
import { normalizePermissions } from '@core/application/scriptPermissions.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(Math.trunc(value), min), max);

const parseId = (value: string): number | null => {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
};

const parseLimit = (value: unknown, field: string, fallback: number, min: number, max: number): number => {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${field} must be a finite number`);
  return clamp(value, min, max);
};

const scriptInput = (value: unknown) => {
  if (!value || typeof value !== 'object') throw new TypeError('Script must be an object');
  const body = value as Record<string, unknown>;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const code = typeof body.code === 'string' ? body.code : '';
  if (!name || name.length > 64) throw new TypeError('Script name must contain 1 to 64 characters');
  if (!code || code.length > 256_000) throw new TypeError('Script code is required and must be at most 256 KB');
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    throw new TypeError('Script enabled flag must be a boolean');
  }
  return {
    name,
    code,
    timeoutMs: parseLimit(body.timeoutMs, 'timeoutMs', 2_000, 100, 30_000),
    memoryMb: parseLimit(body.memoryMb, 'memoryMb', 16, 8, 64),
    enabled: body.enabled !== false,
    permissions: normalizePermissions(body.permissions),
  };
};

const hasAdminAccess = (request: unknown): boolean => {
  const auth = (request as { auth?: { role?: string } }).auth;
  return !auth || auth.role === 'admin';
};

export const createScriptsRouter = (scripts: ScriptRuntime, storeModel: TStoreModelFactory) => {
  const router = express.Router();
  const store = storeModel('scripts');

  router.get('/', async (_request, response, next) => {
    try {
      response.json({ scripts: await store.getAll() });
    } catch (error) {
      next(error);
    }
  });

  router.post('/', async (request, response, next) => {
    if (!hasAdminAccess(request)) {
      response.status(403).json({ error: 'admin role required' });
      return;
    }
    try {
      const script = await store.create(scriptInput(request.body));
      response.status(201).json({ script });
    } catch (error) {
      if (error instanceof TypeError) {
        response.status(400).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.patch('/:id', async (request, response, next) => {
    if (!hasAdminAccess(request)) {
      response.status(403).json({ error: 'admin role required' });
      return;
    }
    try {
      const id = parseId(request.params.id);
      if (!id) {
        response.status(400).json({ error: 'Script ID must be a positive integer' });
        return;
      }
      const script = await store.update(id, scriptInput(request.body));
      if (!script) {
        response.status(404).json({ error: 'Script not found' });
        return;
      }
      response.json({ script });
    } catch (error) {
      if (error instanceof TypeError) {
        response.status(400).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  router.delete('/:id', async (request, response, next) => {
    if (!hasAdminAccess(request)) {
      response.status(403).json({ error: 'admin role required' });
      return;
    }
    try {
      const id = parseId(request.params.id);
      if (!id) {
        response.status(400).json({ error: 'Script ID must be a positive integer' });
        return;
      }
      const removed = await store.delete(id);
      if (!removed) {
        response.status(404).json({ error: 'Script not found' });
        return;
      }
      response.json({ script: removed });
    } catch (error) {
      next(error);
    }
  });

  router.post('/:id/run', async (request, response, next) => {
    if (!hasAdminAccess(request)) {
      response.status(403).json({ error: 'admin role required' });
      return;
    }
    try {
      const id = parseId(request.params.id);
      if (!id) {
        response.status(400).json({ error: 'Script ID must be a positive integer' });
        return;
      }
      const script = await store.getById(id);
      if (!script || typeof script.code !== 'string') {
        response.status(404).json({ error: 'Script not found' });
        return;
      }
      const result = await scripts.run({
        code: script.code,
        scriptId: script.id,
        name: typeof script.name === 'string' ? script.name : undefined,
        permissions: normalizePermissions(script.permissions),
        timeoutMs: typeof script.timeoutMs === 'number' ? script.timeoutMs : 2_000,
        memoryMb: typeof script.memoryMb === 'number' ? script.memoryMb : 16,
      });
      response.json({ result });
    } catch (error) {
      next(error);
    }
  });

  router.post('/run', async (request, response, next) => {
    if (!hasAdminAccess(request)) {
      response.status(403).json({ error: 'admin role required' });
      return;
    }
    try {
      const code = typeof request.body?.code === 'string' ? request.body.code : '';
      if (request.body?.timeoutMs !== undefined && (typeof request.body.timeoutMs !== 'number' || !Number.isFinite(request.body.timeoutMs))) {
        response.status(400).json({ error: 'timeoutMs must be a finite number' });
        return;
      }
      if (request.body?.memoryMb !== undefined && (typeof request.body.memoryMb !== 'number' || !Number.isFinite(request.body.memoryMb))) {
        response.status(400).json({ error: 'memoryMb must be a finite number' });
        return;
      }
      const permissions = normalizePermissions(request.body?.permissions);
      const result = await scripts.run({
        code,
        permissions,
        timeoutMs: typeof request.body?.timeoutMs === 'number' ? request.body.timeoutMs : 2_000,
        memoryMb: typeof request.body?.memoryMb === 'number' ? request.body.memoryMb : 16,
      });
      response.json({ result });
    } catch (error) {
      if (error instanceof TypeError) {
        response.status(400).json({ error: error.message });
        return;
      }
      next(error);
    }
  });

  return router;
};
