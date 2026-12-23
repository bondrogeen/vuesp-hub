import express from 'express';

import type { TStoreModelFactory } from '@shared/stores/types.ts';
import {
  DASHBOARD_PREVIEW_SECTION,
  type IWidgetTile,
} from '@root/shared/dashboardPreview.ts';
import { parseDashboardPreviewInput } from '@server/modules/dashboardPreview/application/layout.ts';

const readTiles = (value: unknown): IWidgetTile[] | null =>
  Array.isArray(value) ? value as IWidgetTile[] : null;

export const createDashboardPreviewRouter = (storeModel: TStoreModelFactory) => {
  const router = express.Router();
  const store = storeModel(DASHBOARD_PREVIEW_SECTION);

  const findLayout = async () => (await store.getById(1)) ?? (await store.getAll())[0];

  router.get('/', async (_request, response, next) => {
    try {
      const record = await findLayout();
      response.json({ tiles: record ? readTiles(record.tiles) : null });
    } catch (error) {
      next(error);
    }
  });

  router.put('/', async (request, response, next) => {
    try {
      const tiles = parseDashboardPreviewInput(request.body);
      const existing = await findLayout();
      const data = { tiles, updatedAt: new Date().toISOString() };
      if (existing) await store.update(existing.id, data);
      else await store.create(data);
      response.json({ tiles });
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
