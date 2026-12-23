import express from 'express';

import type { TStoreModelFactory } from '@shared/stores/types.ts';
import { phoneDeviceId } from '@root/shared/phone.ts';
import {
  INFORMERS_SECTION,
  isInformerDisplayMode,
  type IInformerDisplayConfig,
  type TInformerDisplayMode,
} from '@server/modules/informers/shared/informerDisplay.ts';

const show = (deviceId: string, mode: TInformerDisplayMode, panelId: number | null): IInformerDisplayConfig => ({
  deviceId,
  mode,
  panelId,
});

export const createInformersRouter = (storeModel: TStoreModelFactory) => {
  const router = express.Router();
  const store = storeModel(INFORMERS_SECTION);
  const panels = storeModel('panels');

  router.get('/:deviceId', async (request, response, next) => {
    try {
      const raw = request.params.deviceId ?? '';
      if (!raw.trim()) {
        response.status(400).json({ error: 'deviceId is required' });
        return;
      }
      const deviceId = phoneDeviceId(raw);
      const record = (await store.getAll()).find(item => item.deviceId === deviceId);
      if (!record) {
        response.json(show(deviceId, 'tiles', null));
        return;
      }
      const mode = isInformerDisplayMode(record.mode) ? record.mode : 'tiles';
      const panelId = typeof record.panelId === 'number' && Number.isFinite(record.panelId)
        ? record.panelId
        : null;
      response.json(show(deviceId, mode, panelId));
    } catch (error) {
      next(error);
    }
  });

  router.put('/:deviceId', async (request, response, next) => {
    try {
      const raw = request.params.deviceId ?? '';
      if (!raw.trim()) {
        response.status(400).json({ error: 'deviceId is required' });
        return;
      }
      const deviceId = phoneDeviceId(raw);
      const body = (request.body ?? {}) as Record<string, unknown>;
      if (!isInformerDisplayMode(body.mode)) {
        response.status(400).json({ error: 'mode must be "tiles", "web" or "preview"' });
        return;
      }
      let panelId: number | null;
      if (body.mode === 'preview') {
        if (body.panelId !== undefined && body.panelId !== null) {
          response.status(400).json({ error: 'panelId must be null for preview mode' });
          return;
        }
        panelId = null;
      } else {
        panelId = body.panelId as number | null;
        if (panelId !== null && (typeof panelId !== 'number' || !Number.isInteger(panelId) || panelId <= 0)) {
          response.status(400).json({ error: 'panelId must be a positive integer or null' });
          return;
        }
        if (body.mode === 'web') {
          if (panelId === null) {
            response.status(400).json({ error: 'panelId is required for web mode' });
            return;
          }
          const panel = await panels.getById(panelId);
          if (!panel) {
            response.status(404).json({ error: 'Panel not found' });
            return;
          }
        }
      }

      const config: IInformerDisplayConfig = {
        deviceId,
        mode: body.mode,
        panelId,
      };
      const data = { deviceId: config.deviceId, mode: config.mode, panelId: config.panelId };
      const existing = (await store.getAll()).find(item => item.deviceId === deviceId);
      if (existing) await store.update(existing.id, data);
      else await store.create(data);
      response.json(config);
    } catch (error) {
      next(error);
    }
  });

  return router;
};
