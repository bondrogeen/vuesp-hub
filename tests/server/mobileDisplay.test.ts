import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import { ActionService, type IActionRequest, type IActionResult } from '@core/application/actionService.ts';
import { ObjectRegistry, type IEntity } from '@core/application/objectRegistry.ts';
import type { ICloudService, IMobileTokenRecord } from '@server/modules/cloud/application/cloudService.ts';
import {
  createMobileRouter,
  type IMobileRouterOptions,
} from '@server/modules/mobile/api/mobileRoutes.ts';
import { DASHBOARD_PREVIEW_SECTION } from '@root/shared/dashboardPreview.ts';
import type { IStoreEntity, IStoreModel, TStoreModelFactory } from '@shared/stores/types.ts';

const MOBILE_TOKEN = 'mobile-token';

const tokenRecord: IMobileTokenRecord = {
  tokenHash: 'hash',
  userId: 'user-1',
  userName: 'User',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const fakeCloud = (): ICloudService =>
  ({
    localHubId: 'hub-1',
    verifyMobileToken: (token: string) => (token === MOBILE_TOKEN ? tokenRecord : null),
    localMobileSession: () => ({ token: MOBILE_TOKEN, hubId: 'hub-1', name: null }),
    mobileHub: async () => ({
      id: 'hub-1',
      name: 'Home',
      status: 'active',
      devices: 0,
      lastSeenAt: null,
      lastSnapshotAt: null,
      installedAt: null,
      platform: null,
      installationId: null,
      devicesList: [],
    }),
    action: async () => ({ ok: true }),
  }) as unknown as ICloudService;

const createMemoryStore = (): { storeModel: TStoreModelFactory; sections: Map<string, IStoreEntity[]> } => {
  const sections = new Map<string, IStoreEntity[]>();
  const itemsFor = (key: string): IStoreEntity[] => {
    let items = sections.get(key);
    if (!items) {
      items = [];
      sections.set(key, items);
    }
    return items;
  };
  const storeModel: TStoreModelFactory = (key: string): IStoreModel => ({
    async getAll() {
      return [...itemsFor(key)];
    },
    async getById(id) {
      return itemsFor(key).find(item => item.id === id);
    },
    async create(data) {
      const items = itemsFor(key);
      const item = { ...data, id: items.length ? Math.max(...items.map(entry => entry.id)) + 1 : 1 } as IStoreEntity;
      items.push(item);
      return item;
    },
    async update(id, data) {
      const items = itemsFor(key);
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return null;
      items[index] = { ...items[index], ...data };
      return items[index];
    },
    async delete(id) {
      const items = itemsFor(key);
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return undefined;
      return items.splice(index, 1)[0];
    },
  });
  return { storeModel, sections };
};

const startApi = async (options: IMobileRouterOptions | ICloudService) => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/mobile', createMobileRouter(options));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/mobile`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      }),
  };
};

const authHeaders = (extra: Record<string, string> = {}) => ({
  Authorization: `Bearer ${MOBILE_TOKEN}`,
  ...extra,
});

const makeEntity = (
  deviceId: string,
  key: string,
  options: { value?: unknown; set?: Partial<NonNullable<IEntity['set']>> } = {},
): IEntity => ({
  id: `${deviceId}/${key}`,
  deviceId,
  key,
  name: key,
  type: 'button',
  entityType: 'switch',
  available: true,
  ...(options.value === undefined
    ? {}
    : {
        get: {
          value: options.value,
          status: 'live' as const,
          updatedAt: 1,
          lastChanged: 1,
        },
      }),
  ...(options.set
    ? {
        set: {
          kind: 'native' as const,
          pending: false,
          status: 'idle' as const,
          ack: 'none' as const,
          queue: false,
          ...options.set,
        },
      }
    : {}),
});

const makeObjects = (): ObjectRegistry => {
  const registry = new ObjectRegistry();
  registry.upsertDevice({ deviceId: 'uuid-1', name: 'BMS', ip: '192.0.2.1', online: true });
  registry.syncEntities('uuid-1', [
    makeEntity('uuid-1', 'device.temp', { value: 21.5 }),
    makeEntity('uuid-1', 'device.missing-value'),
  ]);
  registry.upsertDevice({ deviceId: 'phone:raw-1', name: 'Pixel 8', ip: '192.0.2.2', online: true });
  registry.syncEntities('phone:raw-1', [makeEntity('phone:raw-1', 'phone.torch', { value: false })]);
  return registry;
};

test('mobile API requires a token for display, panels and action endpoints', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi({ cloud: fakeCloud(), objects: new ObjectRegistry(), storeModel });
  try {
    for (const [method, path, body] of [
      ['GET', '/display/raw-1', undefined],
      ['GET', '/preview', undefined],
      ['GET', '/panels/1', undefined],
      ['POST', '/action', { deviceId: 'uuid-1', entityKey: 'device.temp', value: 1 }],
    ] as const) {
      const response = await fetch(`${api.url}${path}`, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      assert.equal(response.status, 401, `expected 401 for ${method} ${path}`);
      assert.deepEqual(await response.json(), { error: 'Unauthorized' });
    }

    const wrong = await fetch(`${api.url}/display/raw-1`, {
      headers: { Authorization: 'Bearer wrong-token' },
    });
    assert.equal(wrong.status, 401);

    const customHeader = await fetch(`${api.url}/display/raw-1`, {
      headers: { 'x-mobile-token': MOBILE_TOKEN },
    });
    assert.equal(customHeader.status, 200);
  } finally {
    await api.close();
  }
});

test('GET /display returns tiles by default and resolves web panels with deletion fallback', async () => {
  const { storeModel } = createMemoryStore();
  const panels = storeModel('panels');
  const existing = await panels.create({ name: 'Home', widgets: [] });
  const removed = await panels.create({ name: 'Old', widgets: [] });
  await panels.delete(removed.id);

  const displays = storeModel('informerDisplays');
  await displays.create({ deviceId: 'phone:raw-web', mode: 'web', panelId: existing.id });
  await displays.create({ deviceId: 'phone:raw-deleted', mode: 'web', panelId: removed.id });
  await displays.create({ deviceId: 'phone:raw-broken', mode: 'web', panelId: 'nope' });
  await displays.create({ deviceId: 'phone:raw-tiles', mode: 'tiles', panelId: null });

  const api = await startApi({ cloud: fakeCloud(), objects: new ObjectRegistry(), storeModel });
  try {
    const fallback = await fetch(`${api.url}/display/raw-default`, { headers: authHeaders() });
    assert.equal(fallback.status, 200);
    assert.deepEqual(await fallback.json(), {
      deviceId: 'phone:raw-default',
      mode: 'tiles',
      panelId: null,
    });

    const web = await fetch(`${api.url}/display/phone:raw-web`, { headers: authHeaders() });
    assert.equal(web.status, 200);
    assert.deepEqual(await web.json(), {
      deviceId: 'phone:raw-web',
      mode: 'web',
      panelId: existing.id,
    });

    const prefixed = await fetch(`${api.url}/display/${encodeURIComponent('phone:raw-web')}`, {
      headers: authHeaders(),
    });
    assert.deepEqual(await prefixed.json(), {
      deviceId: 'phone:raw-web',
      mode: 'web',
      panelId: existing.id,
    });

    for (const raw of ['raw-deleted', 'raw-broken']) {
      const response = await fetch(`${api.url}/display/${raw}`, { headers: authHeaders() });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), {
        deviceId: `phone:${raw}`,
        mode: 'tiles',
        panelId: null,
      });
    }

    const tiles = await fetch(`${api.url}/display/raw-tiles`, { headers: authHeaders() });
    assert.deepEqual(await tiles.json(), {
      deviceId: 'phone:raw-tiles',
      mode: 'tiles',
      panelId: null,
    });

    const blank = await fetch(`${api.url}/display/${encodeURIComponent('   ')}`, { headers: authHeaders() });
    assert.equal(blank.status, 400);
  } finally {
    await api.close();
  }
});

test('GET /display returns preview mode regardless of stored panelId and normalizes the id', async () => {
  const { storeModel } = createMemoryStore();
  const displays = storeModel('informerDisplays');
  await displays.create({ deviceId: 'phone:raw-preview', mode: 'preview', panelId: null });
  await displays.create({ deviceId: 'phone:raw-preview-extra', mode: 'preview', panelId: 7 });

  const api = await startApi({ cloud: fakeCloud(), objects: new ObjectRegistry(), storeModel });
  try {
    for (const raw of ['raw-preview', 'phone:raw-preview', '  phone:raw-preview  ']) {
      const response = await fetch(`${api.url}/display/${encodeURIComponent(raw)}`, { headers: authHeaders() });
      assert.equal(response.status, 200, `unexpected status for ${raw}`);
      assert.deepEqual(await response.json(), {
        deviceId: 'phone:raw-preview',
        mode: 'preview',
        panelId: null,
      });
    }

    const extra = await fetch(`${api.url}/display/raw-preview-extra`, { headers: authHeaders() });
    assert.equal(extra.status, 200);
    assert.deepEqual(await extra.json(), {
      deviceId: 'phone:raw-preview-extra',
      mode: 'preview',
      panelId: null,
    });
  } finally {
    await api.close();
  }
});

test('GET /preview returns null or saved dashboard preview tiles', async () => {
  const { storeModel } = createMemoryStore();
  const api = await startApi({ cloud: fakeCloud(), objects: new ObjectRegistry(), storeModel });
  try {
    const empty = await fetch(`${api.url}/preview`, { headers: authHeaders() });
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { tiles: null });

    const tiles = [
      { id: 'tile-1', type: 'info', x: 0, y: 0, w: 2, h: 1, config: { entityId: 'uuid-1/device.temp' } },
      { id: 'tile-2', type: 'button', w: 1, h: 1 },
    ];
    const store = storeModel(DASHBOARD_PREVIEW_SECTION);
    await store.create({ tiles });

    const saved = await fetch(`${api.url}/preview`, { headers: authHeaders() });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), { tiles });

    await store.update(1, { tiles: 'broken' });
    const malformed = await fetch(`${api.url}/preview`, { headers: authHeaders() });
    assert.equal(malformed.status, 200);
    assert.deepEqual(await malformed.json(), { tiles: null });
  } finally {
    await api.close();
  }
});

test('GET /preview returns 503 when storeModel is unavailable', async () => {
  const api = await startApi({ cloud: fakeCloud(), objects: new ObjectRegistry() });
  try {
    const response = await fetch(`${api.url}/preview`, { headers: authHeaders() });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Store model is unavailable' });
  } finally {
    await api.close();
  }
});

test('GET /panels/:id returns panel and entity map from the registry', async () => {
  const { storeModel } = createMemoryStore();
  const panel = await storeModel('panels').create({
    name: 'Home',
    widgets: [
      { id: 'temp', type: 'info', entityId: 'uuid-1/device.temp', pos: { x: 0, y: 0, w: 2, h: 1 } },
      { id: 'dup', type: 'info', entityId: 'uuid-1/device.temp', pos: { x: 2, y: 0, w: 2, h: 1 } },
      { id: 'missing', type: 'info', entityId: 'uuid-1/missing', pos: { x: 0, y: 1, w: 2, h: 1 } },
      { id: 'torch', type: 'button', entityId: 'phone:raw-1/phone.torch', pos: { x: 2, y: 1, w: 2, h: 1 } },
      { id: 'phone-missing', type: 'info', entityId: 'phone:raw-1/missing', pos: { x: 0, y: 2, w: 2, h: 1 } },
      { id: 'no-slash', type: 'info', entityId: 'badentity', pos: { x: 2, y: 2, w: 2, h: 1 } },
      { id: 'empty-key', type: 'info', entityId: 'uuid-1/', pos: { x: 0, y: 3, w: 2, h: 1 } },
      { id: 'no-entity', type: 'info', pos: { x: 2, y: 3, w: 2, h: 1 } },
      null,
    ],
  });

  const registry = makeObjects();
  const api = await startApi({ cloud: fakeCloud(), objects: registry, storeModel });
  try {
    for (const id of ['abc', '0', '-1', '1.5', '   ']) {
      const response = await fetch(`${api.url}/panels/${encodeURIComponent(id)}`, { headers: authHeaders() });
      assert.equal(response.status, 400, `expected 400 for panel id ${JSON.stringify(id)}`);
    }

    const missing = await fetch(`${api.url}/panels/999`, { headers: authHeaders() });
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { error: 'Panel not found' });

    const response = await fetch(`${api.url}/panels/${panel.id}`, { headers: authHeaders() });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      panel: { id: number; name: string; widgets: unknown[] };
      entities: Record<string, IEntity | null>;
    };
    assert.equal(body.panel.id, panel.id);
    assert.equal(body.panel.name, 'Home');
    assert.equal(body.panel.widgets.length, 9);

    assert.equal(body.entities['uuid-1/device.temp']?.id, 'uuid-1/device.temp');
    assert.equal(body.entities['uuid-1/device.temp']?.get?.value, 21.5);
    assert.equal(body.entities['phone:raw-1/phone.torch']?.key, 'phone.torch');
    assert.equal(body.entities['uuid-1/missing'], null);
    assert.equal(body.entities['phone:raw-1/missing'], null);
    assert.equal(body.entities['badentity'], null);
    assert.equal(body.entities['uuid-1/'], null);
    assert.deepEqual(
      Object.keys(body.entities).sort(),
      [
        'badentity',
        'phone:raw-1/missing',
        'phone:raw-1/phone.torch',
        'uuid-1/',
        'uuid-1/device.temp',
        'uuid-1/missing',
      ].sort(),
    );
  } finally {
    await api.close();
  }
});

test('POST /action validates body, passes source ui and maps action results to HTTP statuses', async () => {
  const { storeModel } = createMemoryStore();
  const calls: IActionRequest[] = [];
  let result: IActionResult = {
    requestId: 'r1',
    status: 'confirmed',
    pending: false,
    commands: [],
    at: 1,
  };
  const actions = {
    async execute(request: IActionRequest) {
      calls.push(request);
      return result;
    },
  } as unknown as ActionService;

  const api = await startApi({ cloud: fakeCloud(), objects: new ObjectRegistry(), actions, storeModel });
  try {
    for (const body of [
      {},
      { deviceId: 'uuid-1' },
      { deviceId: 'uuid-1', entityKey: 'device.temp' },
      { deviceId: '   ', entityKey: 'device.temp', value: 1 },
      { deviceId: 'uuid-1', entityKey: '   ', value: 1 },
      { deviceId: 1, entityKey: 'device.temp', value: 1 },
      { deviceId: 'uuid-1', entityKey: 1, value: 1 },
    ]) {
      const response = await fetch(`${api.url}/action`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    }
    assert.equal(calls.length, 0);

    const post = (body: unknown) =>
      fetch(`${api.url}/action`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });

    const cases: Array<[IActionResult, number]> = [
      [{ requestId: 'r2', status: 'accepted', pending: true, commands: [], at: 2 }, 202],
      [
        {
          requestId: 'r3',
          status: 'failed',
          pending: false,
          commands: [],
          error: { code: 'offline', message: 'offline', at: 3 },
          at: 3,
        },
        400,
      ],
      [{ requestId: 'r4', status: 'confirmed', pending: false, commands: [], at: 4 }, 200],
      [
        {
          requestId: 'r5',
          status: 'timeout',
          pending: false,
          commands: [],
          error: { code: 'timeout', message: 'timeout', at: 5 },
          at: 5,
        },
        200,
      ],
    ];

    for (const [nextResult, expectedStatus] of cases) {
      result = nextResult;
      const response = await post({ deviceId: 'uuid-1', entityKey: 'device.temp', value: 0 });
      assert.equal(response.status, expectedStatus, `unexpected status for ${nextResult.status}`);
      assert.deepEqual(await response.json(), nextResult);
    }

    assert.equal(calls.length, cases.length);
    assert.deepEqual(calls[0], {
      deviceId: 'uuid-1',
      entityKey: 'device.temp',
      value: 0,
      source: 'ui',
    });
  } finally {
    await api.close();
  }
});

test('POST /action works with a real ActionService (confirmed, failed, pending and timeout)', async () => {
  const { storeModel } = createMemoryStore();
  const registry = new ObjectRegistry();
  registry.upsertDevice({ deviceId: 'uuid-1', name: 'BMS', ip: '192.0.2.1', online: true });
  registry.syncEntities('uuid-1', [
    makeEntity('uuid-1', 'device.readonly', { value: 1 }),
    makeEntity('uuid-1', 'device.toggle', { value: false, set: { ack: 'none' } }),
    makeEntity('uuid-1', 'device.confirm', { value: false, set: { ack: 'state' } }),
    makeEntity('uuid-1', 'device.timeout', { value: false, set: { ack: 'state' } }),
  ]);
  registry.upsertDevice({ deviceId: 'uuid-offline', name: 'Offline', ip: '192.0.2.3', online: false });
  registry.syncEntities('uuid-offline', [
    makeEntity('uuid-offline', 'device.queued', { value: false, set: { ack: 'none', queue: true } }),
  ]);

  const executed: Array<{ deviceId: string; entityKey: string; value: unknown }> = [];
  const actions = new ActionService({
    registry,
    timeoutMs: 40,
    rateLimit: 100,
    target: {
      async execute(request) {
        executed.push({
          deviceId: request.deviceId,
          entityKey: request.entityKey,
          value: request.value,
        });
        if (request.entityKey === 'device.confirm') {
          registry.updateEntity(request.deviceId, request.entityKey, {});
        }
        return { commands: [{ comm: request.entityKey, ok: true }] };
      },
    },
  });

  const api = await startApi({ cloud: fakeCloud(), objects: registry, actions, storeModel });
  try {
    const post = (body: unknown) =>
      fetch(`${api.url}/action`, {
        method: 'POST',
        headers: authHeaders({ 'content-type': 'application/json' }),
        body: JSON.stringify(body),
      });

    const readonly = await post({ deviceId: 'uuid-1', entityKey: 'device.readonly', value: 2 });
    assert.equal(readonly.status, 400);
    const readonlyBody = (await readonly.json()) as IActionResult;
    assert.equal(readonlyBody.status, 'failed');
    assert.equal(readonlyBody.error?.code, 'not_writable');

    const toggle = await post({ deviceId: 'uuid-1', entityKey: 'device.toggle', value: true });
    assert.equal(toggle.status, 200);
    const toggleBody = (await toggle.json()) as IActionResult;
    assert.equal(toggleBody.status, 'accepted');
    assert.equal(toggleBody.pending, false);

    const confirm = await post({ deviceId: 'uuid-1', entityKey: 'device.confirm', value: true });
    assert.equal(confirm.status, 200);
    const confirmBody = (await confirm.json()) as IActionResult;
    assert.equal(confirmBody.status, 'confirmed');

    const timeout = await post({ deviceId: 'uuid-1', entityKey: 'device.timeout', value: true });
    assert.equal(timeout.status, 200);
    const timeoutBody = (await timeout.json()) as IActionResult;
    assert.equal(timeoutBody.status, 'timeout');
    assert.equal(timeoutBody.error?.code, 'timeout');

    const queued = await post({ deviceId: 'uuid-offline', entityKey: 'device.queued', value: true });
    assert.equal(queued.status, 202);
    const queuedBody = (await queued.json()) as IActionResult;
    assert.equal(queuedBody.status, 'accepted');
    assert.equal(queuedBody.pending, true);

    assert.deepEqual(
      executed.map(call => call.entityKey).sort(),
      ['device.confirm', 'device.timeout', 'device.toggle'],
    );
    assert.equal(registry.getEntity('uuid-offline', 'device.queued')?.set?.pending, true);
  } finally {
    await api.close();
  }
});

test('mobile routes return 503 when dependencies are unavailable', async () => {
  const { storeModel } = createMemoryStore();
  const cloud = fakeCloud();

  const noStore = await startApi({ cloud, objects: new ObjectRegistry() });
  try {
    const display = await fetch(`${noStore.url}/display/raw-1`, { headers: authHeaders() });
    assert.equal(display.status, 503);
    const preview = await fetch(`${noStore.url}/preview`, { headers: authHeaders() });
    assert.equal(preview.status, 503);
    const panels = await fetch(`${noStore.url}/panels/1`, { headers: authHeaders() });
    assert.equal(panels.status, 503);
    const action = await fetch(`${noStore.url}/action`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ deviceId: 'uuid-1', entityKey: 'device.temp', value: 1 }),
    });
    assert.equal(action.status, 503);
  } finally {
    await noStore.close();
  }

  const noObjects = await startApi({ cloud, storeModel });
  try {
    const panels = await fetch(`${noObjects.url}/panels/1`, { headers: authHeaders() });
    assert.equal(panels.status, 503);
  } finally {
    await noObjects.close();
  }

  const noCloud = await startApi({ storeModel });
  try {
    const session = await fetch(`${noCloud.url}/session`, { method: 'POST' });
    assert.equal(session.status, 503);
    const display = await fetch(`${noCloud.url}/display/raw-1`, { headers: authHeaders() });
    assert.equal(display.status, 503);
  } finally {
    await noCloud.close();
  }
});

test('createMobileRouter remains compatible with the legacy (cloud) signature', async () => {
  const api = await startApi(fakeCloud());
  try {
    const session = await fetch(`${api.url}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(session.status, 200);
    assert.equal(((await session.json()) as { token: string }).token, MOBILE_TOKEN);

    const hub = await fetch(`${api.url}/hub`, { headers: authHeaders() });
    assert.equal(hub.status, 200);
    assert.equal(((await hub.json()) as { id: string }).id, 'hub-1');

    const display = await fetch(`${api.url}/display/raw-1`, { headers: authHeaders() });
    assert.equal(display.status, 503);
    const preview = await fetch(`${api.url}/preview`, { headers: authHeaders() });
    assert.equal(preview.status, 503);
    const panels = await fetch(`${api.url}/panels/1`, { headers: authHeaders() });
    assert.equal(panels.status, 503);
    const action = await fetch(`${api.url}/action`, {
      method: 'POST',
      headers: authHeaders({ 'content-type': 'application/json' }),
      body: JSON.stringify({ deviceId: 'uuid-1', entityKey: 'device.temp', value: 1 }),
    });
    assert.equal(action.status, 503);
  } finally {
    await api.close();
  }
});
