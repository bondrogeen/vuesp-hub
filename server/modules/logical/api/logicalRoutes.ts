import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';

import type { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import { LogicalNotFoundError, LogicalValidationError } from '@server/modules/logical/domain/logicalErrors.ts';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const paramValue = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value[0] ?? '' : value ?? '';

const viewerAllowed = (request: Request, response: Response, next: NextFunction): void => {
  const auth = (request as Request & { auth?: { role?: string } }).auth;
  if (auth?.role === 'viewer') {
    response.status(403).json({ error: 'Viewer cannot modify logical devices' });
    return;
  }
  next();
};

const handleFailure = (response: Response, error: unknown): boolean => {
  if (error instanceof LogicalNotFoundError) {
    response.status(404).json({ error: error.message });
    return true;
  }
  if (error instanceof LogicalValidationError) {
    response.status(400).json({ error: error.message });
    return true;
  }
  return false;
};

export const createLogicalRouter = (logical: LogicalService) => {
  const router = Router();

  router.get('/devices', async (_request, response, next) => {
    try {
      response.json({ devices: await logical.list() });
    } catch (error) {
      next(error);
    }
  });

  router.get('/raw', (_request, response, next) => {
    try {
      response.json({ devices: logical.listRaw() });
    } catch (error) {
      next(error);
    }
  });

  router.post('/sync/vuesp', viewerAllowed, async (_request, response, next) => {
    try {
      response.json(await logical.syncVuesp());
    } catch (error) {
      if (handleFailure(response, error)) return;
      next(error);
    }
  });

  router.post('/devices', viewerAllowed, async (request, response, next) => {
    try {
      const device = await logical.create(request.body);
      response.status(201).json({ device });
    } catch (error) {
      if (handleFailure(response, error)) return;
      next(error);
    }
  });

  router.put('/devices/:logicalId', viewerAllowed, async (request, response, next) => {
    try {
      const device = await logical.update(paramValue(request.params.logicalId), request.body);
      if (!device) {
        response.status(404).json({ error: 'Logical device not found' });
        return;
      }
      response.json({ device });
    } catch (error) {
      if (handleFailure(response, error)) return;
      next(error);
    }
  });

  router.delete('/devices/:logicalId', viewerAllowed, async (request, response, next) => {
    try {
      const removed = await logical.remove(paramValue(request.params.logicalId));
      if (!removed) {
        response.status(404).json({ error: 'Logical device not found' });
        return;
      }
      response.status(204).end();
    } catch (error) {
      if (handleFailure(response, error)) return;
      next(error);
    }
  });

  router.post('/actions', viewerAllowed, async (request, response, next) => {
    try {
      const body: unknown = request.body;
      if (
        !isRecord(body)
        || typeof body.logicalId !== 'string'
        || !body.logicalId.trim()
        || typeof body.capability !== 'string'
        || !body.capability.trim()
        || !Object.prototype.hasOwnProperty.call(body, 'value')
      ) {
        response.status(400).json({ error: 'logicalId, capability and value are required' });
        return;
      }
      const requestId = typeof body.requestId === 'string' && body.requestId.trim()
        ? body.requestId.trim()
        : undefined;
      const result = await logical.execute({
        logicalId: body.logicalId,
        capability: body.capability,
        value: body.value,
        ...(requestId === undefined ? {} : { requestId }),
        source: 'ui',
      });
      response.status(result.status === 'failed' ? 400 : 200).json(result);
    } catch (error) {
      if (handleFailure(response, error)) return;
      next(error);
    }
  });

  return router;
};
