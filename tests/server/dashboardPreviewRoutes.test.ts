import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import { createDashboardPreviewRouter } from '@server/modules/dashboardPreview/api/dashboardPreviewRoutes.ts';
import { DASHBOARD_PREVIEW_SECTION } from '@root/shared/dashboardPreview.ts';
import type { IStoreEntity, IStoreModel, TStoreModelFactory } from '@shared/stores/types.ts';

interface IMemoryStore extends IStoreModel {
  items: IStoreEntity[];
}

const createMemoryStore = (): { storeModel: TStoreModelFactory; sections: Map<string, IMemoryStore> } => {
  const sections = new Map<string, IMemoryStore>();
  const storeModel: TStoreModelFactory = (key: string): IStoreModel => {
    let store = sections.get(key);
    if (!store) {
      const items: IStoreEntity[] = [];
      store = {
        items,
        async getAll() {
          return [...items];
        },
        async getById(id) {
          return items.find(item => item.id === id);
        },
        async create(data) {
          const item = { ...data, id: items.length ? Math.max(...items.map(entry => entry.id)) + 1 : 1 } as IStoreEntity;
          items.push(item);
          return item;
        },
        async update(id, data) {
          const index = items.findIndex(item => item.id === id);
          if (index < 0) return null;
          items[index] = { ...items[index], ...data };
          return items[index];
        },
        async delete(id) {
          const index = items.findIndex(item => item.id === id);
          if (index < 0) return undefined;
          return items.splice(index, 1)[0];
        },
      };
      sections.set(key, store);
    }
    return store;
  };
  return { storeModel, sections };
};

const startApi = async (storeModel: TStoreModelFactory) => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/dashboard-preview', createDashboardPreviewRouter(storeModel));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/dashboard-preview`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      }),
  };
};

const putJson = (url: string, body: unknown) =>
  fetch(url, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

test('GET returns null tiles when no layout is saved', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    const response = await fetch(`${api.url}/`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { tiles: null });
  } finally {
    await api.close();
  }
});

test('PUT saves valid tiles, GET returns them and repeated PUT updates the same record', async () => {
  const { storeModel, sections } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    const tiles = [
      { id: 'tile-1', type: 'info', x: 0, y: 0, w: 2, h: 1, config: { entityId: 'uuid-1/device.temp', title: 'Temp' }, extra: 'ignored' },
      { id: 'tile-2', type: 'button', w: 1, h: 1 },
    ];
    const put = await putJson(`${api.url}/`, { tiles });
    assert.equal(put.status, 200);
    assert.deepEqual(await put.json(), {
      tiles: [
        { id: 'tile-1', type: 'info', x: 0, y: 0, w: 2, h: 1, config: { entityId: 'uuid-1/device.temp', title: 'Temp' } },
        { id: 'tile-2', type: 'button', w: 1, h: 1 },
      ],
    });

    const read = await fetch(`${api.url}/`);
    assert.equal(read.status, 200);
    const readBody = (await read.json()) as { tiles: unknown[] };
    assert.deepEqual(readBody, {
      tiles: [
        { id: 'tile-1', type: 'info', x: 0, y: 0, w: 2, h: 1, config: { entityId: 'uuid-1/device.temp', title: 'Temp' } },
        { id: 'tile-2', type: 'button', w: 1, h: 1 },
      ],
    });
    assert.equal('id' in readBody, false, 'store id must not leak into the API response');

    const records = await storeModel(DASHBOARD_PREVIEW_SECTION).getAll();
    assert.equal(records.length, 1);
    assert.equal(typeof records[0]?.updatedAt, 'string');
    const firstId = records[0]?.id;

    const nextTiles = [{ id: 'tile-3', type: 'chart', x: 1, y: 2, w: 4, h: 3, config: { metric: 'power' } }];
    const update = await putJson(`${api.url}/`, { tiles: nextTiles });
    assert.equal(update.status, 200);
    assert.deepEqual(await update.json(), { tiles: nextTiles });

    const afterUpdate = await storeModel(DASHBOARD_PREVIEW_SECTION).getAll();
    assert.equal(afterUpdate.length, 1, 'PUT must update the existing record instead of creating a duplicate');
    assert.equal(afterUpdate[0]?.id, firstId);
    assert.deepEqual(afterUpdate[0]?.tiles, nextTiles);
    assert.equal(sections.get(DASHBOARD_PREVIEW_SECTION)?.items.length, 1);

    const final = await fetch(`${api.url}/`);
    assert.deepEqual(await final.json(), { tiles: nextTiles });
  } finally {
    await api.close();
  }
});

test('PUT accepts an empty tiles array and GET returns it', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    const put = await putJson(`${api.url}/`, { tiles: [] });
    assert.equal(put.status, 200);
    assert.deepEqual(await put.json(), { tiles: [] });

    const read = await fetch(`${api.url}/`);
    assert.equal(read.status, 200);
    assert.deepEqual(await read.json(), { tiles: [] });
  } finally {
    await api.close();
  }
});

test('PUT validates the request body and keeps the previous layout on errors', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    const valid = [{ id: 'tile-1', type: 'info', w: 1, h: 1 }];
    const saved = await putJson(`${api.url}/`, { tiles: valid });
    assert.equal(saved.status, 200);

    const tooMany = Array.from({ length: 101 }, (_, index) => ({
      id: `tile-${index}`,
      type: 'info',
      w: 1,
      h: 1,
    }));

    for (const body of [
      [],
      {},
      { tiles: null },
      { tiles: 'nope' },
      { tiles: {} },
      { tiles: tooMany },
      { tiles: [null] },
      { tiles: ['tile'] },
      { tiles: [{ type: 'info', w: 1, h: 1 }] },
      { tiles: [{ id: '', type: 'info', w: 1, h: 1 }] },
      { tiles: [{ id: '   ', type: 'info', w: 1, h: 1 }] },
      { tiles: [{ id: 1, type: 'info', w: 1, h: 1 }] },
      { tiles: [{ id: 'x'.repeat(129), type: 'info', w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: '', w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: '   ', w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 1, w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'x'.repeat(65), w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 0, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: -1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 25, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: '2', h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1, h: 0 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1, h: -1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1, h: 25 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1, h: '2' }] },
      { tiles: [{ id: 'tile-1', type: 'info', x: -1, w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', x: '0', w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', y: -1, w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', y: '1', w: 1, h: 1 }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1, h: 1, config: null }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1, h: 1, config: [] }] },
      { tiles: [{ id: 'tile-1', type: 'info', w: 1, h: 1, config: 'nope' }] },
    ]) {
      const response = await putJson(`${api.url}/`, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof ((await response.json()) as { error?: unknown }).error, 'string');
    }

    const records = await storeModel(DASHBOARD_PREVIEW_SECTION).getAll();
    assert.equal(records.length, 1);
    assert.deepEqual(records[0]?.tiles, valid);

    const read = await fetch(`${api.url}/`);
    assert.deepEqual(await read.json(), { tiles: valid });
  } finally {
    await api.close();
  }
});

test('PUT accepts a tile count equal to the maximum', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    const tiles = Array.from({ length: 100 }, (_, index) => ({
      id: `tile-${index}`,
      type: 'info',
      x: index % 10,
      y: Math.floor(index / 10),
      w: 1,
      h: 1,
      config: { index },
    }));
    const response = await putJson(`${api.url}/`, { tiles });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { tiles });
  } finally {
    await api.close();
  }
});

test('GET sanitizes malformed stored tiles to null', async () => {
  const { storeModel } = createMemoryStore();
  await storeModel(DASHBOARD_PREVIEW_SECTION).create({ tiles: 'broken' });
  const api = await startApi(storeModel);
  try {
    const response = await fetch(`${api.url}/`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { tiles: null });
  } finally {
    await api.close();
  }
});
