import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import { createInformersRouter } from '@server/modules/informers/api/informerDisplayRoutes.ts';
import { INFORMERS_SECTION } from '@server/modules/informers/shared/informerDisplay.ts';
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
  app.use('/api/v1/informers', createInformersRouter(storeModel));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/informers`,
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

test('GET returns default tiles config and normalizes raw/phone: device ids', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    for (const raw of ['raw-1', 'phone:raw-1', '  phone:raw-1  ']) {
      const response = await fetch(`${api.url}/${encodeURIComponent(raw)}`);
      assert.equal(response.status, 200, `unexpected status for ${raw}`);
      assert.deepEqual(await response.json(), {
        deviceId: 'phone:raw-1',
        mode: 'tiles',
        panelId: null,
      });
    }
  } finally {
    await api.close();
  }
});

test('PUT persists tiles/web config, updates existing record and GET returns it', async () => {
  const { storeModel, sections } = createMemoryStore();
  const panels = storeModel('panels');
  const panel = await panels.create({ name: 'Home', widgets: [] });
  await panels.create({ name: 'Office', widgets: [] });

  const api = await startApi(storeModel);
  try {
    const tiles = await putJson(`${api.url}/raw-1`, { mode: 'tiles', panelId: null });
    assert.equal(tiles.status, 200);
    assert.deepEqual(await tiles.json(), {
      deviceId: 'phone:raw-1',
      mode: 'tiles',
      panelId: null,
    });

    const listed = await fetch(`${api.url}/raw-1`);
    assert.equal(listed.status, 200);
    const listedBody = (await listed.json()) as Record<string, unknown>;
    assert.deepEqual(listedBody, {
      deviceId: 'phone:raw-1',
      mode: 'tiles',
      panelId: null,
    });
    assert.equal('id' in listedBody, false, 'store id must not leak into the API response');

    const web = await putJson(`${api.url}/phone:raw-1`, { mode: 'web', panelId: panel.id });
    assert.equal(web.status, 200);
    assert.deepEqual(await web.json(), {
      deviceId: 'phone:raw-1',
      mode: 'web',
      panelId: panel.id,
    });

    const records = await storeModel(INFORMERS_SECTION).getAll();
    assert.equal(records.length, 1, 'PUT must update the existing record instead of creating a duplicate');
    assert.equal(records[0]?.mode, 'web');
    assert.equal(records[0]?.panelId, panel.id);
    assert.equal(sections.get(INFORMERS_SECTION)?.items.length, 1);

    const updated = await putJson(`${api.url}/raw-1`, { mode: 'tiles', panelId: null });
    assert.equal(updated.status, 200);
    const afterUpdate = await storeModel(INFORMERS_SECTION).getAll();
    assert.equal(afterUpdate.length, 1);
    assert.equal(afterUpdate[0]?.mode, 'tiles');
    assert.equal(afterUpdate[0]?.panelId, null);

    const final = await fetch(`${api.url}/raw-1`);
    assert.deepEqual(await final.json(), {
      deviceId: 'phone:raw-1',
      mode: 'tiles',
      panelId: null,
    });
  } finally {
    await api.close();
  }
});

test('PUT persists preview mode with null or omitted panelId and GET returns preview', async () => {
  const { storeModel, sections } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    for (const body of [
      { mode: 'preview', panelId: null },
      { mode: 'preview' },
    ]) {
      const id = body.panelId === null ? 'raw-preview-null' : 'raw-preview-omitted';
      const response = await putJson(`${api.url}/${id}`, body);
      assert.equal(response.status, 200, `expected 200 for ${JSON.stringify(body)}`);
      assert.deepEqual(await response.json(), {
        deviceId: `phone:${id}`,
        mode: 'preview',
        panelId: null,
      });

      const listed = await fetch(`${api.url}/${id}`);
      assert.equal(listed.status, 200);
      assert.deepEqual(await listed.json(), {
        deviceId: `phone:${id}`,
        mode: 'preview',
        panelId: null,
      });
    }

    const records = await storeModel(INFORMERS_SECTION).getAll();
    assert.equal(records.length, 2);
    assert.equal(sections.get(INFORMERS_SECTION)?.items.length, 2);

    const updated = await putJson(`${api.url}/raw-preview-null`, { mode: 'preview', panelId: null });
    assert.equal(updated.status, 200);
    const afterUpdate = await storeModel(INFORMERS_SECTION).getAll();
    assert.equal(afterUpdate.length, 2, 'PUT must update the existing record instead of creating a duplicate');
    assert.equal(afterUpdate.filter(record => record.deviceId === 'phone:raw-preview-null').length, 1);
  } finally {
    await api.close();
  }
});

test('PUT preview mode rejects a non-null panelId', async () => {
  const { storeModel } = createMemoryStore();
  const panel = await storeModel('panels').create({ name: 'Home', widgets: [] });
  const api = await startApi(storeModel);
  try {
    for (const body of [
      { mode: 'preview', panelId: panel.id },
      { mode: 'preview', panelId: 0 },
      { mode: 'preview', panelId: -1 },
      { mode: 'preview', panelId: '1' },
      { mode: 'preview', panelId: false },
    ]) {
      const response = await putJson(`${api.url}/raw-1`, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof ((await response.json()) as { error?: unknown }).error, 'string');
    }

    assert.equal((await storeModel(INFORMERS_SECTION).getAll()).length, 0);
    const listed = await fetch(`${api.url}/raw-1`);
    assert.deepEqual(await listed.json(), {
      deviceId: 'phone:raw-1',
      mode: 'tiles',
      panelId: null,
    });
  } finally {
    await api.close();
  }
});

test('PUT validates mode and panelId', async () => {
  const { storeModel } = createMemoryStore();
  const panel = await storeModel('panels').create({ name: 'Home', widgets: [] });
  const api = await startApi(storeModel);
  try {
    for (const body of [
      {},
      { mode: 'invalid', panelId: null },
      { mode: null, panelId: null },
      { mode: 'tiles' },
      { mode: 'tiles', panelId: 0 },
      { mode: 'tiles', panelId: -1 },
      { mode: 'tiles', panelId: 1.5 },
      { mode: 'tiles', panelId: '1' },
      { mode: 'tiles', panelId: true },
      { mode: 'web', panelId: null },
      { mode: 'web' },
    ]) {
      const response = await putJson(`${api.url}/raw-1`, body);
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
      assert.equal(typeof ((await response.json()) as { error?: unknown }).error, 'string');
    }

    const valid = await putJson(`${api.url}/raw-1`, { mode: 'web', panelId: panel.id });
    assert.equal(valid.status, 200);
    assert.equal((await storeModel(INFORMERS_SECTION).getAll()).length, 1);
  } finally {
    await api.close();
  }
});

test('PUT web mode returns 404 when the panel does not exist and does not save', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    const response = await putJson(`${api.url}/raw-1`, { mode: 'web', panelId: 999 });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Panel not found' });
    assert.equal((await storeModel(INFORMERS_SECTION).getAll()).length, 0);
  } finally {
    await api.close();
  }
});

test('blank deviceId is rejected for GET and PUT', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi(storeModel);
  try {
    const get = await fetch(`${api.url}/${encodeURIComponent('   ')}`);
    assert.equal(get.status, 400);

    const put = await putJson(`${api.url}/${encodeURIComponent('   ')}`, { mode: 'tiles', panelId: null });
    assert.equal(put.status, 400);
    assert.equal((await storeModel(INFORMERS_SECTION).getAll()).length, 0);
  } finally {
    await api.close();
  }
});

test('GET sanitizes malformed stored records', async () => {
  const { storeModel } = createMemoryStore();
  const store = storeModel(INFORMERS_SECTION);
  await store.create({ deviceId: 'phone:raw-1', mode: 'bogus', panelId: 'nope' });
  await store.create({ deviceId: 'phone:raw-2', mode: 'tiles', panelId: Number.NaN });

  const api = await startApi(storeModel);
  try {
    const first = await fetch(`${api.url}/raw-1`);
    assert.deepEqual(await first.json(), {
      deviceId: 'phone:raw-1',
      mode: 'tiles',
      panelId: null,
    });

    const second = await fetch(`${api.url}/raw-2`);
    assert.deepEqual(await second.json(), {
      deviceId: 'phone:raw-2',
      mode: 'tiles',
      panelId: null,
    });
  } finally {
    await api.close();
  }
});
