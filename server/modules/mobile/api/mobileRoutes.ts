import { Router } from 'express';
import type { NextFunction, Request, Response } from 'express';

import type { ICloudService, IMobileTokenRecord } from '@server/modules/cloud/application/cloudService.ts';
import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import type { ActionService } from '@core/application/actionService.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';
import { errorMessageOr } from '@root/shared/errors.ts';
import { phoneDeviceId } from '@root/shared/phone.ts';
import { DASHBOARD_PREVIEW_SECTION, type IWidgetTile } from '@root/shared/dashboardPreview.ts';
import {
  INFORMERS_SECTION,
  isInformerDisplayMode,
  type IInformerDisplayConfig,
} from '@server/modules/informers/shared/informerDisplay.ts';

interface MobileRequest extends Request {
  mobileUser?: IMobileTokenRecord;
}

export interface IMobileRouterOptions {
  cloud?: ICloudService;
  objects?: ObjectRegistry;
  actions?: ActionService;
  storeModel?: TStoreModelFactory;
}

const readParam = (value: string | string[] | undefined): string =>
  Array.isArray(value) ? value[0] ?? '' : value ?? '';

const readBearer = (request: Request): string => {
  const header = request.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice('Bearer '.length).trim();
  const custom = request.headers['x-mobile-token'];
  return typeof custom === 'string' ? custom.trim() : '';
};

const isCloudService = (value: IMobileRouterOptions | ICloudService): value is ICloudService =>
  typeof (value as ICloudService).verifyMobileToken === 'function';

const resolveOptions = (options: IMobileRouterOptions | ICloudService): IMobileRouterOptions =>
  isCloudService(options) ? { cloud: options } : options;

/** LAN API for the mobile app. Pairing uses the Vuesp cloud session. */
export const createMobileRouter = (input: IMobileRouterOptions | ICloudService) => {
  const { cloud, objects, actions, storeModel } = resolveOptions(input);
  const router = Router();

  router.post('/session', async (request: Request, response: Response) => {
    if (!cloud) {
      response.status(503).json({ error: 'Cloud service is unavailable' });
      return;
    }
    const accessToken = (request.body as { accessToken?: unknown } | undefined)?.accessToken;
    const token = typeof accessToken === 'string' ? accessToken.trim() : '';
    if (token.length < 16) {
      response.json(cloud.localMobileSession());
      return;
    }

    try {
      response.json(await cloud.mobileSession(token));
    } catch {
      response.json(cloud.localMobileSession());
    }
  });

  router.use((request: MobileRequest, response: Response, next) => {
    if (!cloud) {
      response.status(503).json({ error: 'Cloud service is unavailable' });
      return;
    }
    const user = cloud.verifyMobileToken(readBearer(request));
    if (!user) {
      response.status(401).json({ error: 'Unauthorized' });
      return;
    }
    request.mobileUser = user;
    next();
  });

  router.get('/hub', async (_request: Request, response: Response) => {
    try {
      response.json(await cloud!.mobileHub());
    } catch (error) {
      response.status(502).json({ error: errorMessageOr(error, 'Could not load hub') });
    }
  });

  router.post('/devices/:deviceId/action', async (request: Request, response: Response) => {
    const body = (request.body ?? {}) as { tileId?: unknown; tileKey?: unknown; value?: unknown };
    const tileId = typeof body.tileId === 'string' ? body.tileId : '';
    const tileKey = typeof body.tileKey === 'string' ? body.tileKey : '';
    if (!tileId && !tileKey) {
      response.status(400).json({ error: 'tileId or tileKey is required' });
      return;
    }

    const result = await cloud!.action(String(request.params.deviceId ?? ''), tileId, tileKey, body.value);
    response.status(result.ok ? 200 : 400).json(result);
  });

  router.get('/display/:deviceId', async (request: Request, response: Response, next: NextFunction) => {
    try {
      if (!storeModel) {
        response.status(503).json({ error: 'Store model is unavailable' });
        return;
      }
      const raw = readParam(request.params.deviceId);
      if (!raw.trim()) {
        response.status(400).json({ error: 'deviceId is required' });
        return;
      }
      const deviceId = phoneDeviceId(raw);
      const fallback: IInformerDisplayConfig = { deviceId, mode: 'tiles', panelId: null };
      const record = (await storeModel(INFORMERS_SECTION).getAll()).find(item => item.deviceId === deviceId);
      if (!record || !isInformerDisplayMode(record.mode)) {
        response.json(fallback);
        return;
      }
      if (record.mode === 'tiles') {
        const panelId = typeof record.panelId === 'number' && Number.isFinite(record.panelId)
          ? record.panelId
          : null;
        response.json({ deviceId, mode: 'tiles', panelId });
        return;
      }
      if (record.mode === 'preview') {
        response.json({ deviceId, mode: 'preview', panelId: null });
        return;
      }
      const panelId = record.panelId;
      if (typeof panelId !== 'number' || !Number.isFinite(panelId)) {
        response.json(fallback);
        return;
      }
      const panel = await storeModel('panels').getById(panelId);
      if (!panel) {
        response.json(fallback);
        return;
      }
      response.json({ deviceId, mode: 'web', panelId });
    } catch (error) {
      next(error);
    }
  });

  router.get('/preview', async (_request: Request, response: Response, next: NextFunction) => {
    try {
      if (!storeModel) {
        response.status(503).json({ error: 'Store model is unavailable' });
        return;
      }
      const store = storeModel(DASHBOARD_PREVIEW_SECTION);
      const record = (await store.getById(1)) ?? (await store.getAll())[0];
      const tiles = record && Array.isArray(record.tiles) ? record.tiles as IWidgetTile[] : null;
      response.json({ tiles });
    } catch (error) {
      next(error);
    }
  });

  router.get('/panels/:id', async (request: Request, response: Response, next: NextFunction) => {
    try {
      if (!storeModel) {
        response.status(503).json({ error: 'Store model is unavailable' });
        return;
      }
      if (!objects) {
        response.status(503).json({ error: 'Object registry is unavailable' });
        return;
      }
      const id = Number(readParam(request.params.id));
      if (!Number.isInteger(id) || id <= 0) {
        response.status(400).json({ error: 'Panel ID must be a positive integer' });
        return;
      }
      const panel = await storeModel('panels').getById(id);
      if (!panel) {
        response.status(404).json({ error: 'Panel not found' });
        return;
      }
      const entities: Record<string, ReturnType<ObjectRegistry['getEntity']>> = {};
      const widgets = Array.isArray(panel.widgets) ? panel.widgets : [];
      for (const widget of widgets) {
        const entityId = widget && typeof widget === 'object'
          ? (widget as { entityId?: unknown }).entityId
          : undefined;
        if (typeof entityId !== 'string' || !entityId || entityId in entities) continue;
        const slash = entityId.indexOf('/');
        if (slash <= 0 || slash === entityId.length - 1) {
          entities[entityId] = null;
          continue;
        }
        const deviceId = entityId.slice(0, slash);
        const entityKey = entityId.slice(slash + 1);
        entities[entityId] = objects.getEntity(deviceId, entityKey);
      }
      response.json({ panel, entities });
    } catch (error) {
      next(error);
    }
  });

  router.post('/action', async (request: Request, response: Response, next: NextFunction) => {
    try {
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (
        typeof body.deviceId !== 'string'
        || !body.deviceId.trim()
        || typeof body.entityKey !== 'string'
        || !body.entityKey.trim()
        || !('value' in body)
      ) {
        response.status(400).json({ error: 'deviceId, entityKey and value are required' });
        return;
      }
      if (!actions) {
        response.status(503).json({ error: 'Action service is unavailable' });
        return;
      }
      const result = await actions.execute({
        deviceId: body.deviceId,
        entityKey: body.entityKey,
        value: body.value,
        source: 'ui',
      });
      response.status(result.pending ? 202 : result.status === 'failed' ? 400 : 200).json(result);
    } catch (error) {
      next(error);
    }
  });

  return router;
};
