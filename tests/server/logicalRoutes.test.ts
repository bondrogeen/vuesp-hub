import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import type { ActionService, IActionRequest } from '@core/application/actionService.ts';
import { ObjectRegistry, type IEntity } from '@core/application/objectRegistry.ts';
import { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import { createLogicalRouter } from '@server/modules/logical/api/logicalRoutes.ts';
import type { IStoreEntity, IStoreModel, TStoreModelFactory } from '@shared/stores/types.ts';

const createMemoryStoreModel = (): TStoreModelFactory => {
  const sections = new Map<string, IStoreEntity[]>();
  return (key: string): IStoreModel => ({
    async getAll() {
      return [...(sections.get(key) ?? [])];
    },
    async getById(id) {
      return (sections.get(key) ?? []).find(item => item.id === id);
    },
    async create(data) {
      const items = sections.get(key) ?? [];
      sections.set(key, items);
      const item = { ...data, id: items.length ? Math.max(...items.map(entry => entry.id)) + 1 : 1 } as IStoreEntity;
      items.push(item);
      return item;
    },
    async update(id, data) {
      const items = sections.get(key) ?? [];
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return null;
      items[index] = { ...items[index], ...data };
      return items[index];
    },
    async delete(id) {
      const items = sections.get(key) ?? [];
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return undefined;
      return items.splice(index, 1)[0];
    },
  });
};

const relay = (key: string, name: string): IEntity => ({
  id: `kc868-a6/${key}`,
  deviceId: 'kc868-a6',
  key,
  name,
  type: 'switch',
  entityType: 'switch',
  available: true,
  get: { value: false, status: 'live', updatedAt: 1, lastChanged: 1 },
  set: { kind: 'expression', pending: false, status: 'idle', ack: 'state', queue: false, constraints: {} },
});

const createService = () => {
  const objects = new ObjectRegistry();
  objects.upsertDevice({
    deviceId: 'kc868-a6',
    source: 'vuesp',
    name: 'Vuesp KC868-A6',
    ip: '192.168.1.50',
    online: true,
  });
  objects.syncEntities('kc868-a6', [
    relay('device.output.1', 'Реле 1'),
    relay('device.output.2', 'Реле 2'),
  ]);
  const calls: IActionRequest[] = [];
  const actions = {
    async execute(input: IActionRequest) {
      calls.push(input);
      return {
        requestId: input.requestId ?? 'generated',
        status: 'accepted',
        pending: false,
        commands: [],
        at: 1,
      };
    },
  } as unknown as ActionService;
  const service = new LogicalService({
    objects,
    actions,
    storeModel: createMemoryStoreModel(),
  });
  return { service, calls };
};

const startApi = async (role: string, service: LogicalService) => {
  const app = express();
  app.use(express.json());
  app.use((request, _response, next) => {
    (request as express.Request & { auth?: { role: string } }).auth = { role };
    next();
  });
  app.use('/api/v1/logical', createLogicalRouter(service));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/logical`,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => error ? reject(error) : resolve());
    }),
  };
};

const deviceBody = {
  logicalId: 'kitchen-relay',
  name: 'Реле кухни',
  area: 'Кухня',
  aliases: ['Свет на кухне'],
  parentDeviceId: 'kc868-a6',
  capabilities: [{ key: 'power', name: 'Питание', type: 'on_off', access: 'rw' }],
  bindings: [{
    id: 'binding-1',
    capabilityKey: 'power',
    direction: 'both',
    provider: 'vuesp',
    deviceId: 'kc868-a6',
    entityKey: 'device.output.1',
    transform: { kind: 'none' },
  }],
  expose: { ha: true, yandex: false },
};

test('logical API supports CRUD, raw candidates, sync and actions', async () => {
  const { service, calls } = createService();
  const api = await startApi('user', service);
  const json = (method: string, path: string, body?: unknown) => fetch(`${api.url}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  try {
    const empty = await json('GET', '/devices');
    assert.equal(empty.status, 200);
    assert.deepEqual(await empty.json(), { devices: [] });

    const raw = await json('GET', '/raw');
    assert.equal(raw.status, 200);
    const rawBody = await raw.json();
    assert.equal(rawBody.devices.length, 1);
    assert.equal(rawBody.devices[0].deviceId, 'kc868-a6');

    const created = await json('POST', '/devices', deviceBody);
    assert.equal(created.status, 201);
    const createdBody = await created.json();
    assert.equal(createdBody.device.logicalId, 'kitchen-relay');
    assert.equal(createdBody.device.parentName, 'Vuesp KC868-A6');
    assert.equal(createdBody.device.state.power.value, false);

    const list = await json('GET', '/devices');
    assert.equal((await list.json()).devices.length, 1);

    const updated = await json('PUT', '/devices/kitchen-relay', { name: 'Свет кухни' });
    assert.equal(updated.status, 200);
    assert.equal((await updated.json()).device.name, 'Свет кухни');

    const invalidUpdate = await json('PUT', '/devices/kitchen-relay', { capabilities: [] });
    assert.equal(invalidUpdate.status, 400);

    const nullExpose = await json('PUT', '/devices/kitchen-relay', { expose: null });
    assert.equal(nullExpose.status, 400);
    assert.match((await nullExpose.json()).error, /expose must be an object/);

    const partialExpose = await json('PUT', '/devices/kitchen-relay', { expose: { ha: false } });
    assert.equal(partialExpose.status, 200);
    assert.deepEqual((await partialExpose.json()).device.expose, { ha: false, yandex: false });

    const missingUpdate = await json('PUT', '/devices/missing', { name: 'x' });
    assert.equal(missingUpdate.status, 404);

    const action = await json('POST', '/actions', {
      logicalId: 'kitchen-relay',
      capability: 'power',
      value: 'on',
      requestId: 'req-1',
    });
    assert.equal(action.status, 200);
    const actionBody = await action.json();
    assert.equal(actionBody.status, 'accepted');
    assert.equal(actionBody.value, true);
    assert.equal(actionBody.results[0].requestId, 'req-1:binding-1');
    assert.equal(calls[0]?.value, true);
    assert.equal(calls[0]?.source, 'ui');

    const invalidAction = await json('POST', '/actions', {
      logicalId: 'kitchen-relay',
      capability: 'power',
      value: 'maybe',
    });
    assert.equal(invalidAction.status, 400);
    assert.equal((await invalidAction.json()).error.code, 'invalid_value');

    const missingAction = await json('POST', '/actions', {
      logicalId: 'missing',
      capability: 'power',
      value: true,
    });
    assert.equal(missingAction.status, 404);

    const malformedAction = await json('POST', '/actions', { logicalId: 'kitchen-relay' });
    assert.equal(malformedAction.status, 400);

    const sync = await json('POST', '/sync/vuesp');
    assert.equal(sync.status, 200);
    const syncBody = await sync.json();
    assert.equal(syncBody.created, 1);
    assert.equal(syncBody.devices.length, 2);

    const removed = await json('DELETE', '/devices/kitchen-relay');
    assert.equal(removed.status, 204);
    const removedAgain = await json('DELETE', '/devices/kitchen-relay');
    assert.equal(removedAgain.status, 404);
  } finally {
    await api.close();
  }
});

test('logical API forbids mutations for viewers but keeps reads available', async () => {
  const { service, calls } = createService();
  const api = await startApi('viewer', service);
  const send = (method: string, path: string, body?: unknown) => fetch(`${api.url}${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  try {
    const list = await send('GET', '/devices');
    assert.equal(list.status, 200);
    const raw = await send('GET', '/raw');
    assert.equal(raw.status, 200);

    assert.equal((await send('POST', '/devices', deviceBody)).status, 403);
    assert.equal((await send('PUT', '/devices/kitchen-relay', { name: 'x' })).status, 403);
    assert.equal((await send('DELETE', '/devices/kitchen-relay')).status, 403);
    assert.equal((await send('POST', '/sync/vuesp')).status, 403);
    assert.equal((await send('POST', '/actions', {
      logicalId: 'kitchen-relay',
      capability: 'power',
      value: true,
    })).status, 403);
    assert.equal(calls.length, 0);
    assert.deepEqual(await service.list(), []);
  } finally {
    await api.close();
  }
});
