import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import type { ActionService, IActionRequest } from '@core/application/actionService.ts';
import { ObjectRegistry, type IEntity } from '@core/application/objectRegistry.ts';
import { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import type {
  ILogicalActionRequest,
  ILogicalActionResult,
  ILogicalDeviceView,
} from '@server/modules/logical/domain/types.ts';
import { mapLogicalDevicesToEntities } from '@server/modules/voice/mapping.ts';
import { createVoiceCatalog } from '@server/modules/voice/service.ts';
import { createVoiceRouter } from '@server/modules/voice/routes.ts';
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

const entity = (
  key: string,
  name: string,
  overrides: Partial<IEntity> = {},
): IEntity => ({
  id: `kc868-a6/${key}`,
  deviceId: 'kc868-a6',
  key,
  name,
  type: 'switch',
  entityType: 'switch',
  available: true,
  get: { value: false, status: 'live', updatedAt: 1, lastChanged: 1 },
  set: {
    kind: 'expression',
    pending: false,
    status: 'idle',
    ack: 'state',
    queue: false,
    constraints: {},
  },
  ...overrides,
});

const createObjects = () => {
  const objects = new ObjectRegistry();
  objects.upsertDevice({
    deviceId: 'kc868-a6',
    source: 'vuesp',
    name: 'Vuesp KC868-A6',
    ip: '192.168.1.50',
    online: true,
  });
  objects.syncEntities('kc868-a6', [
    entity('device.output.1', 'Реле 1', {
      get: { value: true, status: 'live', updatedAt: 1, lastChanged: 1 },
    }),
    entity('socket.coffee', 'Розетка', {
      get: { value: false, status: 'live', updatedAt: 1, lastChanged: 1 },
    }),
    entity('sensor.temp', 'Температура', {
      type: 'info',
      entityType: 'sensor',
      get: { value: 22.5, display: '22.5 °C', status: 'live', updatedAt: 1, lastChanged: 1 },
      set: undefined,
    }),
  ]);
  return objects;
};

test('voice catalog maps a logical light capability and hides the covered raw relay', async () => {
  const objects = createObjects();
  const storeModel = createMemoryStoreModel();
  const actions = { execute: async () => { throw new Error('not used'); } } as unknown as ActionService;
  const logical = new LogicalService({ objects, actions, storeModel });

  await logical.create({
    logicalId: 'vuesp-kc868-a6-relay-1',
    name: 'Реле 1',
    area: 'Кухня',
    aliases: ['Свет на кухне'],
    icon: 'bulb',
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
    source: 'vuesp',
  });

  const catalog = createVoiceCatalog({ objects, storeModel, logical });
  const entities = await catalog();

  const relay = entities.find(item => item.name === 'Реле 1');
  assert.ok(relay);
  assert.equal(relay.domain, 'light');
  assert.equal(relay.id, 'light.vuesp_kc868_a6_relay_1');
  assert.equal(relay.objectId, 'vuesp_kc868_a6_relay_1');
  assert.equal(relay.area, 'Кухня');
  assert.equal(relay.state, 'on');
  assert.deepEqual(relay.attributes, { aliases: ['Свет на кухне'] });
  assert.equal(relay.logicalId, 'vuesp-kc868-a6-relay-1');
  assert.equal(relay.capability, 'power');
  assert.deepEqual(relay.write, {
    deviceId: 'kc868-a6',
    entityKey: 'power',
    logicalId: 'vuesp-kc868-a6-relay-1',
    capability: 'power',
    kind: 'bool',
  });

  assert.equal(entities.filter(item => item.domain === 'light').length, 1);
  assert.equal(entities.filter(item => item.domain === 'switch').length, 1);
  assert.equal(entities.some(item => item.sourceKey === 'device.output.1'), false);
  const sensor = entities.find(item => item.sourceKey === 'sensor.temp');
  assert.equal(sensor?.domain, 'sensor');
  assert.equal(sensor?.state, '22.5');
});

test('logical on_off maps to light, switch or binary sensor by name and write binding', () => {
  const base = {
    area: '',
    aliases: [],
    icon: 'socket',
    parentDeviceId: 'kc868-a6',
    capabilities: [{
      key: 'power',
      name: 'Питание',
      type: 'on_off' as const,
      access: 'rw' as const,
    }],
    bindings: [{
      id: 'binding-1',
      capabilityKey: 'power',
      direction: 'read' as const,
      provider: 'vuesp' as const,
      deviceId: 'kc868-a6',
      entityKey: 'device.output.1',
      transform: { kind: 'none' as const },
    }],
    expose: { ha: true, yandex: false },
    source: 'vuesp' as const,
    state: { power: { value: true, status: 'live' as const } },
    parentName: 'Vuesp KC868-A6',
  };
  const readOnly: ILogicalDeviceView = {
    ...base,
    logicalId: 'read-only-relay',
    name: 'Реле только чтение',
  };
  const light: ILogicalDeviceView = {
    ...base,
    logicalId: 'hall-light',
    name: 'Свет',
    area: 'Зал',
    bindings: [{ ...base.bindings[0]!, direction: 'both' }],
  };
  const relay: ILogicalDeviceView = {
    ...base,
    logicalId: 'relay-2',
    name: 'Реле 2',
    bindings: [{ ...base.bindings[0]!, direction: 'write' }],
  };
  const both: ILogicalDeviceView = {
    ...base,
    logicalId: 'both-relay',
    name: 'Реле оба',
    bindings: [{ ...base.bindings[0]!, direction: 'both' }],
  };

  const mapped = mapLogicalDevicesToEntities([readOnly, light, relay, both]);

  const ro = mapped.find(item => item.name === 'Реле только чтение');
  assert.ok(ro);
  assert.equal(ro.domain, 'binary_sensor');
  assert.equal(ro.state, 'on');
  assert.equal(ro.write, undefined);

  const lightEntity = mapped.find(item => item.name === 'Свет');
  assert.ok(lightEntity);
  assert.equal(lightEntity.domain, 'light');
  assert.equal(lightEntity.id, 'light.hall_light');
  assert.equal(lightEntity.area, 'Зал');
  assert.equal(lightEntity.write?.kind, 'bool');
  assert.equal(lightEntity.write?.logicalId, 'hall-light');
  assert.equal(lightEntity.write?.capability, 'power');

  const relayEntity = mapped.find(item => item.name === 'Реле 2');
  assert.ok(relayEntity);
  assert.equal(relayEntity.domain, 'switch');
  assert.equal(relayEntity.id, 'switch.relay_2');
  assert.equal(relayEntity.write?.kind, 'bool');
  assert.equal(relayEntity.write?.logicalId, 'relay-2');

  const bothEntity = mapped.find(item => item.name === 'Реле оба');
  assert.ok(bothEntity);
  assert.equal(bothEntity.domain, 'switch');
  assert.equal(bothEntity.write?.logicalId, 'both-relay');
});

test('MCP HassTurnOn/HassTurnOff routes logical switches to logical.execute and raw switches to actions', async () => {
  const objects = createObjects();
  const storeModel = createMemoryStoreModel();
  const logicalView: ILogicalDeviceView = {
    logicalId: 'vuesp-kc868-a6-relay-1',
    name: 'Свет',
    area: 'Зал',
    aliases: ['Свет на кухне'],
    icon: 'socket',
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
    source: 'vuesp',
    state: { power: { value: false, status: 'live' } },
    parentName: 'Vuesp KC868-A6',
  };
  const logicalCalls: ILogicalActionRequest[] = [];
  const logical = {
    listForVoice: async () => [logicalView],
    consumedRawTargets: async () => [{ deviceId: 'kc868-a6', entityKey: 'device.output.1' }],
    async execute(request: ILogicalActionRequest): Promise<ILogicalActionResult> {
      logicalCalls.push(request);
      return {
        logicalId: request.logicalId,
        capability: request.capability,
        value: request.value,
        status: 'confirmed',
        pending: false,
        results: [],
        at: 1,
      };
    },
  } as unknown as LogicalService;

  const actionCalls: IActionRequest[] = [];
  const actions = {
    async execute(input: IActionRequest) {
      actionCalls.push(input);
      return {
        requestId: input.requestId ?? 'generated',
        status: 'accepted',
        pending: false,
        commands: [],
        at: 1,
      };
    },
  } as unknown as ActionService;

  const previousToken = process.env.VUESP_VOICE_TOKEN;
  process.env.VUESP_VOICE_TOKEN = 'test-token';
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice', createVoiceRouter({ objects, actions, storeModel, logical }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/api/v1/voice/mcp/assist`;

  const callTool = async (name: string, args: Record<string, unknown>) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer test-token',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
    });
    assert.equal(response.status, 200);
    return await response.json() as {
      result: { content: Array<{ text: string }>; isError: boolean };
    };
  };

  try {
    const off = await callTool('intent__HassTurnOff', { name: 'Свет' });
    assert.equal(off.result.isError, false);
    assert.match(off.result.content[0]!.text, /action_done/);

    const onByAlias = await callTool('intent__HassTurnOn', { name: '  свет на кухне ' });
    assert.equal(onByAlias.result.isError, false);
    assert.match(onByAlias.result.content[0]!.text, /action_done/);

    const on = await callTool('intent__HassTurnOn', { name: 'Свет' });
    assert.equal(on.result.isError, false);
    assert.match(on.result.content[0]!.text, /action_done/);

    assert.deepEqual(logicalCalls, [
      {
        logicalId: 'vuesp-kc868-a6-relay-1',
        capability: 'power',
        value: false,
        source: 'voice',
      },
      {
        logicalId: 'vuesp-kc868-a6-relay-1',
        capability: 'power',
        value: true,
        source: 'voice',
      },
      {
        logicalId: 'vuesp-kc868-a6-relay-1',
        capability: 'power',
        value: true,
        source: 'voice',
      },
    ]);
    assert.equal(actionCalls.length, 0);

    const raw = await callTool('intent__HassTurnOn', { name: 'Розетка' });
    assert.equal(raw.result.isError, false);
    assert.equal(actionCalls.length, 1);
    assert.equal(actionCalls[0]?.deviceId, 'kc868-a6');
    assert.equal(actionCalls[0]?.entityKey, 'socket.coffee');
    assert.equal(actionCalls[0]?.value, true);
    assert.equal(actionCalls[0]?.source, 'voice');
    assert.equal(logicalCalls.length, 3);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (previousToken === undefined) delete process.env.VUESP_VOICE_TOKEN;
    else process.env.VUESP_VOICE_TOKEN = previousToken;
  }
});

test('voice catalog with logical hides offline Vuesp duplicates but keeps online raw and adapter entities', async () => {
  const objects = createObjects();
  objects.upsertDevice({
    deviceId: 'vuesp-legacy',
    source: 'vuesp',
    name: 'Vuesp legacy',
    ip: '192.168.1.99',
    online: false,
  });
  objects.syncEntities('vuesp-legacy', [
    entity('device.output.1', 'Реле 1', {
      id: 'vuesp-legacy/device.output.1',
      deviceId: 'vuesp-legacy',
    }),
  ]);
  objects.upsertDevice({
    deviceId: '1dfddcdf-offline',
    name: 'Offline duplicate',
    ip: '192.168.1.98',
    online: false,
  });
  objects.syncEntities('1dfddcdf-offline', [
    entity('device.output.1', 'Реле 1', {
      id: '1dfddcdf-offline/device.output.1',
      deviceId: '1dfddcdf-offline',
    }),
  ]);
  objects.upsertDevice({
    deviceId: 'adapter-dimmer',
    source: 'adapter',
    name: 'Adapter dimmer',
    ip: '192.168.1.60',
    online: true,
  });
  objects.syncEntities('adapter-dimmer', [
    entity('socket.adapter', 'Розетка адаптера', {
      id: 'adapter-dimmer/socket.adapter',
      deviceId: 'adapter-dimmer',
    }),
  ]);
  objects.upsertDevice({
    deviceId: 'adapter-offline',
    source: 'adapter',
    name: 'Adapter offline',
    ip: '192.168.1.61',
    online: false,
  });
  objects.syncEntities('adapter-offline', [
    entity('socket.offline', 'Розетка офлайн', {
      id: 'adapter-offline/socket.offline',
      deviceId: 'adapter-offline',
    }),
  ]);

  const storeModel = createMemoryStoreModel();
  const actions = { execute: async () => { throw new Error('not used'); } } as unknown as ActionService;
  const logical = new LogicalService({ objects, actions, storeModel });
  await logical.create({
    logicalId: 'vuesp-kc868-a6-relay-1',
    name: 'Реле 1',
    area: 'Кухня',
    aliases: ['Свет на кухне'],
    icon: 'bulb',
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
    source: 'vuesp',
  });

  const catalog = createVoiceCatalog({ objects, storeModel, logical });
  const entities = await catalog();

  assert.equal(entities.some(item => item.deviceId === 'vuesp-legacy'), false);
  assert.ok(entities.some(item => item.deviceId === 'kc868-a6' && item.sourceKey === 'socket.coffee'));
  assert.ok(entities.some(item => item.deviceId === 'kc868-a6' && item.sourceKey === 'sensor.temp'));
  assert.ok(entities.some(item => item.deviceId === 'adapter-dimmer' && item.sourceKey === 'socket.adapter'));
  assert.equal(entities.some(item => item.deviceId === '1dfddcdf-offline'), false);
  assert.ok(entities.some(item => item.deviceId === 'adapter-offline' && item.sourceKey === 'socket.offline'));
});
