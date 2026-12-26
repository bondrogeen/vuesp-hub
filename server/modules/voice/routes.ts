import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import type { Request, Response, NextFunction } from 'express';

import type { ActionService } from '@core/application/actionService.ts';
import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import type { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import { bearerToken } from '@server/modules/auth/api/middleware.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

import { handleMcpMessage, type IMcpDeps } from './mcp.ts';
import { createVoiceCatalog } from './service.ts';

export interface IVoiceRouterOptions {
  objects: ObjectRegistry;
  actions: ActionService;
  storeModel: TStoreModelFactory;
  logical?: LogicalService;
}

const tokensEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * MCP endpoint used by external voice clients (Home Assistant Assist and
 * similar). It has its own Bearer token because such clients are not browsers
 * with a session cookie, and it is mounted before the hub session guard.
 */
export const createVoiceDeps = ({ objects, actions, storeModel, logical }: IVoiceRouterOptions): IMcpDeps => {
  const loadEntities = createVoiceCatalog({ objects, storeModel, ...(logical ? { logical } : {}) });
  return {
    loadEntities,
    execute: input => {
      if (input.logicalId && input.capability) {
        if (!logical) {
          return Promise.resolve({
            status: 'failed' as const,
            pending: false,
            error: { message: 'Logical layer is not available' },
          });
        }
        return logical.execute({
          logicalId: input.logicalId,
          capability: input.capability,
          value: input.value,
          source: 'voice',
        });
      }
      return actions.execute({
        deviceId: input.deviceId,
        entityKey: input.entityKey,
        value: input.value,
        source: 'voice',
      });
    },
  };
};

export const createVoiceRouter = (options: IVoiceRouterOptions) => {
  const router = Router();
  const deps = createVoiceDeps(options);
  let warnedOpen = false;
  let warnedDisabled = false;

  router.post('/mcp/assist', async (request: Request, response: Response, next: NextFunction) => {
    try {
      const expected = process.env.VUESP_VOICE_TOKEN?.trim();
      if (expected) {
        const provided = bearerToken(request.headers.authorization);
        if (!provided || !tokensEqual(provided, expected)) {
          response.status(401).json({ error: 'Unauthorized' });
          return;
        }
      } else if (process.env.VUESP_VOICE_ALLOW_OPEN?.trim() === '1') {
        if (!warnedOpen) {
          warnedOpen = true;
          console.warn('Voice MCP endpoint is open: VUESP_VOICE_ALLOW_OPEN=1 is set without VUESP_VOICE_TOKEN');
        }
      } else {
        if (!warnedDisabled) {
          warnedDisabled = true;
          console.warn('Voice MCP endpoint is disabled: set VUESP_VOICE_TOKEN or VUESP_VOICE_ALLOW_OPEN=1');
        }
        response.status(503).json({ error: 'Voice MCP endpoint is disabled: set VUESP_VOICE_TOKEN' });
        return;
      }

      const body: unknown = request.body;
      if (!isRecord(body)) {
        response.status(400).json({ error: 'Invalid JSON-RPC message' });
        return;
      }

      const reply = await handleMcpMessage(body, deps);
      if (reply.body === undefined) {
        response.status(reply.status).end();
        return;
      }
      response.status(reply.status).json(reply.body);
    } catch (error) {
      next(error);
    }
  });

  router.all('/mcp/assist', (_request: Request, response: Response) => {
    response.setHeader('Allow', 'POST');
    response.status(405).json({ error: 'Method not allowed' });
  });

  return router;
};
