import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ActionService, type IActionRequest, type IActionResult, type IActionTarget } from '@core/application/actionService.ts';
import { ObjectRegistry, type IEntity, type IGetChannel, type ISetChannel } from '@core/application/objectRegistry.ts';
import { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import type { ILogicalDeviceView } from '@server/modules/logical/domain/types.ts';
import type { IStoreEntity, IStoreModel, TStoreModelFactory } from '@shared/stores/types.ts';

const read = (value: unknown, display?: unknown): IGetChannel => ({
  value,
  ...(display === undefined ? {} : { display }),
  status: 'live',
  updatedAt: 1,
  lastChanged: 1,
});

const write = (constraints: NonNullable<ISetChannel['constraints']> = {}): ISetChannel => ({
  kind: 'expression',
  pending: false,
  status: 'idle',
  ack: 'state',
  queue: false,
  constraints,
});

const entity = (
  deviceId: string,
  key: string,
  name: string,
  overrides: Partial<IEntity> = {},
): IEntity => ({
  id: `${deviceId}/${key}`,
  deviceId,
  key,
  name,
  type: 'switch',
  entityType: 'switch',
  available: true,
  get: read(false),
  set: write(),
  ...overrides,
});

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

const createRegistry = (): ObjectRegistry => {
  const registry = new ObjectRegistry();
  registry.upsertDevice({
    deviceId: 'kc868-a6',
    source: 'vuesp',
    name: 'Vuesp KC868-A6',
    ip: '192.168.1.50',
    online: true,
  });
  registry.syncEntities('kc868-a6', [
    entity('kc868-a6', 'device.output.1', 'Реле 1'),
    entity('kc868-a6', 'device.output.2', 'Реле 2'),
    entity('kc868-a6', 'sensor.temp', 'Температура', {
      type: 'info',
      entityType: 'sensor',
      get: read(22.5, '22.5 °C'),
      set: undefined,
    }),
  ]);
  return registry;
};

interface IFakeActionCall extends IActionRequest {
  requestId: string;
}

const createFakeActions = (
  resolve: (input: IActionRequest) => IActionResult | Promise<IActionResult>,
) => {
  const calls: IFakeActionCall[] = [];
  const actions = {
    async execute(input: IActionRequest): Promise<IActionResult> {
      calls.push({ ...input, requestId: input.requestId ?? 'generated' });
      return resolve(input);
    },
  } as unknown as ActionService;
  return { actions, calls };
};

const resultFor = (
  input: IActionRequest,
  status: IActionResult['status'],
  extra: Partial<IActionResult> = {},
): IActionResult => ({
  requestId: input.requestId ?? 'generated',
  status,
  pending: false,
  commands: [],
  at: 1,
  ...extra,
});

const deviceInput = (overrides: Record<string, unknown> = {}) => ({
  logicalId: 'kitchen-relay',
  name: 'Реле кухни',
  area: 'Кухня',
  aliases: ['Свет на кухне'],
  icon: 'bulb',
  parentDeviceId: 'kc868-a6',
  capabilities: [{
    key: 'power',
    name: 'Питание',
    type: 'on_off',
    access: 'rw',
  }],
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
  source: 'manual',
  ...overrides,
});

const setup = (resolve?: (input: IActionRequest) => IActionResult | Promise<IActionResult>) => {
  const objects = createRegistry();
  const storeModel = createMemoryStoreModel();
  const fake = createFakeActions(resolve ?? (input => resultFor(input, 'confirmed')));
  const service = new LogicalService({ objects, actions: fake.actions, storeModel });
  return { objects, storeModel, service, ...fake };
};

test('logical service creates, validates, updates and removes devices', async () => {
  const { service } = setup();

  const created = await service.create(deviceInput());
  assert.equal(created.logicalId, 'kitchen-relay');
  assert.equal(created.parentName, 'Vuesp KC868-A6');
  assert.deepEqual(created.state, {
    power: { value: false, status: 'live', updatedAt: 1 },
  });
  assert.deepEqual(created.aliases, ['Свет на кухне']);

  await assert.rejects(() => service.create(deviceInput()), /already exists/);
  await assert.rejects(() => service.create(deviceInput({ logicalId: 'empty', capabilities: [] })), /non-empty/);
  await assert.rejects(() => service.create(deviceInput({
    logicalId: 'dup-cap',
    capabilities: [
      { key: 'power', name: 'Питание', type: 'on_off', access: 'rw' },
      { key: 'power', name: 'Ещё', type: 'on_off', access: 'rw' },
    ],
  })), /Duplicate capability/);
  await assert.rejects(() => service.create(deviceInput({
    logicalId: 'bad-binding',
    bindings: [{
      id: 'b',
      capabilityKey: 'missing',
      direction: 'both',
      provider: 'vuesp',
      deviceId: 'kc868-a6',
      entityKey: 'device.output.1',
    }],
  })), /unknown capability/);
  await assert.rejects(() => service.create(deviceInput({
    logicalId: 'bad-direction',
    bindings: [{
      id: 'b',
      capabilityKey: 'power',
      direction: 'sideways',
      provider: 'vuesp',
      deviceId: 'kc868-a6',
      entityKey: 'device.output.1',
    }],
  })), /direction/);
  await assert.rejects(() => service.create(deviceInput({
    logicalId: 'missing-target',
    bindings: [{
      id: 'b',
      capabilityKey: 'power',
      direction: 'both',
      provider: 'vuesp',
      deviceId: 'kc868-a6',
      entityKey: 'device.output.99',
    }],
  })), /Raw entity is not available/);
  await assert.rejects(() => service.create(deviceInput({
    logicalId: 'enum-without-items',
    capabilities: [{ key: 'mode', name: 'Режим', type: 'enum', access: 'rw' }],
    bindings: [],
  })), /items is required/);

  const updated = await service.update('kitchen-relay', {
    name: 'Свет кухни',
    aliases: ['Кухонный свет'],
    expose: { ha: true },
  });
  assert.equal(updated?.name, 'Свет кухни');
  assert.deepEqual(updated?.aliases, ['Кухонный свет']);
  assert.deepEqual(updated?.expose, { ha: true, yandex: false });
  assert.equal((await service.get('kitchen-relay'))?.name, 'Свет кухни');
  assert.equal(await service.get('missing'), null);
  assert.equal(await service.update('missing', { name: 'x' }), null);

  const hidden = await service.update('kitchen-relay', { expose: { ha: false } });
  assert.deepEqual(hidden?.expose, { ha: false, yandex: false });
  const yandexOnly = await service.update('kitchen-relay', { expose: { yandex: true } });
  assert.deepEqual(yandexOnly?.expose, { ha: false, yandex: true });
  await assert.rejects(() => service.update('kitchen-relay', { expose: null }), /expose must be an object/);
  await assert.rejects(() => service.update('kitchen-relay', { expose: 'ha' }), /expose must be an object/);

  await assert.rejects(() => service.update('kitchen-relay', { logicalId: 'renamed' }), /cannot be changed/);

  assert.equal(await service.remove('kitchen-relay'), true);
  assert.equal(await service.remove('kitchen-relay'), false);
  assert.deepEqual(await service.list(), []);
});

test('syncVuesp creates relay devices idempotently and keeps user edits', async () => {
  const { objects, service } = setup();

  const first = await service.syncVuesp();
  assert.equal(first.created, 2);
  assert.equal(first.devices.length, 2);
  const relay1 = first.devices.find(device => device.logicalId === 'vuesp-kc868-a6-relay-1');
  const relay2 = first.devices.find(device => device.logicalId === 'vuesp-kc868-a6-relay-2');
  assert.ok(relay1);
  assert.ok(relay2);
  assert.equal(relay1.name, 'Реле 1');
  assert.equal(relay1.parentDeviceId, 'kc868-a6');
  assert.equal(relay1.parentName, 'Vuesp KC868-A6');
  assert.equal(relay1.source, 'vuesp');
  assert.deepEqual(relay1.aliases, []);
  assert.equal(relay1.icon, 'socket');
  assert.equal(relay2.icon, 'socket');
  assert.deepEqual(relay1.expose, { ha: true, yandex: false });
  assert.deepEqual(relay1.capabilities, [{
    key: 'power',
    name: 'Питание',
    type: 'on_off',
    access: 'rw',
  }]);
  assert.equal(relay1.bindings.length, 1);
  const binding = relay1.bindings[0]!;
  assert.equal(binding.capabilityKey, 'power');
  assert.equal(binding.direction, 'both');
  assert.equal(binding.provider, 'vuesp');
  assert.equal(binding.deviceId, 'kc868-a6');
  assert.equal(binding.entityKey, 'device.output.1');
  assert.deepEqual(binding.transform, { kind: 'none' });
  assert.ok(binding.id);
  assert.equal(relay1.bindings.some(item => item.entityKey === 'device.output.1'), true);

  await service.update('vuesp-kc868-a6-relay-1', {
    name: 'Реле в прихожей',
    aliases: ['Прихожая'],
    icon: 'bulb',
  });
  const second = await service.syncVuesp();
  assert.equal(second.created, 0);
  assert.equal(second.devices.length, 2);
  const preserved = second.devices.find(device => device.logicalId === 'vuesp-kc868-a6-relay-1');
  assert.equal(preserved?.name, 'Реле в прихожей');
  assert.deepEqual(preserved?.aliases, ['Прихожая']);
  assert.equal(preserved?.icon, 'bulb');

  objects.upsertEntities('kc868-a6', [entity('kc868-a6', 'device.output.3', 'Реле 3')]);
  const third = await service.syncVuesp();
  assert.equal(third.created, 1);
  assert.equal(third.devices.length, 3);
  assert.ok(third.devices.some(device => device.logicalId === 'vuesp-kc868-a6-relay-3'));
});

test('syncVuesp skips offline Vuesp devices and creates relays for online ones', async () => {
  const objects = new ObjectRegistry();
  objects.upsertDevice({
    deviceId: 'offline-duplicate',
    source: 'vuesp',
    name: 'Офлайн дубль',
    ip: '192.168.1.51',
    online: false,
  });
  objects.syncEntities('offline-duplicate', [entity('offline-duplicate', 'device.output.1', 'Реле 1')]);

  const storeModel = createMemoryStoreModel();
  const fake = createFakeActions(input => resultFor(input, 'confirmed'));
  const service = new LogicalService({ objects, actions: fake.actions, storeModel });

  const offline = await service.syncVuesp();
  assert.equal(offline.created, 0);
  assert.deepEqual(offline.devices, []);

  objects.upsertDevice({
    deviceId: 'online-device',
    source: 'vuesp',
    name: 'Онлайн',
    ip: '192.168.1.52',
    online: true,
  });
  objects.syncEntities('online-device', [entity('online-device', 'device.output.1', 'Реле 1')]);

  const online = await service.syncVuesp();
  assert.equal(online.created, 1);
  assert.deepEqual(online.devices.map(device => device.logicalId), ['vuesp-online-device-relay-1']);
});

test('state projection follows entity values, online status and missing raw entities', async () => {
  const { objects, service } = setup();
  await service.create(deviceInput());

  let view = await service.get('kitchen-relay');
  assert.deepEqual(view?.state.power, { value: false, status: 'live', updatedAt: 1 });

  objects.updateEntity('kc868-a6', 'device.output.1', {
    get: { ...read(true, 'Вкл'), status: 'live', updatedAt: 5 },
  });
  view = await service.get('kitchen-relay');
  assert.deepEqual(view?.state.power, { value: true, status: 'live', updatedAt: 5, display: 'Вкл' });

  objects.setOnline('kc868-a6', false);
  view = await service.get('kitchen-relay');
  assert.equal(view?.state.power.status, 'stale');
  assert.equal(view?.state.power.value, true);

  objects.syncEntities('kc868-a6', []);
  view = await service.get('kitchen-relay');
  assert.equal(view?.state.power.status, 'unknown');
  assert.equal(view?.state.power.value, undefined);
});

test('execute normalizes on_off values and passes per-binding request ids', async () => {
  const { service, calls } = setup();
  await service.create(deviceInput());

  const on = await service.execute({
    logicalId: 'kitchen-relay',
    capability: 'power',
    value: 'вкл',
    requestId: 'req-1',
    source: 'ui',
  });
  assert.equal(on.status, 'confirmed');
  assert.equal(on.value, true);
  assert.equal(on.pending, false);
  assert.equal(on.error, undefined);
  assert.deepEqual(on.results, [{
    bindingId: 'binding-1',
    deviceId: 'kc868-a6',
    entityKey: 'device.output.1',
    status: 'confirmed',
    requestId: 'req-1:binding-1',
  }]);
  assert.equal(calls[0]?.value, true);
  assert.equal(calls[0]?.deviceId, 'kc868-a6');
  assert.equal(calls[0]?.entityKey, 'device.output.1');
  assert.equal(calls[0]?.source, 'ui');
  assert.equal(calls[0]?.requestId, 'req-1:binding-1');
  assert.equal(calls[0]?.timeoutMs, 5_000);

  const off = await service.execute({
    logicalId: 'kitchen-relay',
    capability: 'power',
    value: 'off',
  });
  assert.equal(off.status, 'confirmed');
  assert.equal(off.value, false);
  assert.equal(calls[1]?.value, false);

  const boolOn = await service.execute({
    logicalId: 'kitchen-relay',
    capability: 'power',
    value: true,
  });
  assert.equal(boolOn.value, true);
  assert.equal(calls[2]?.value, true);

  const zero = await service.execute({
    logicalId: 'kitchen-relay',
    capability: 'power',
    value: 0,
  });
  assert.equal(zero.value, false);

  const invalid = await service.execute({
    logicalId: 'kitchen-relay',
    capability: 'power',
    value: 'maybe',
  });
  assert.equal(invalid.status, 'failed');
  assert.equal(invalid.pending, false);
  assert.equal(invalid.error?.code, 'invalid_value');
  assert.deepEqual(invalid.results, []);
  assert.equal(calls.length, 4);
});

test('execute validates number, enum, text, read-only and missing bindings', async () => {
  const { service, calls } = setup(input => resultFor(input, 'accepted'));
  await service.create({
    logicalId: 'multi',
    name: 'Мульти',
    aliases: [],
    capabilities: [
      { key: 'level', name: 'Уровень', type: 'number', access: 'rw', min: 0, max: 10 },
      {
        key: 'mode',
        name: 'Режим',
        type: 'enum',
        access: 'rw',
        items: [
          { name: 'Авто', value: 'auto' },
          { name: 'Ручной', value: 'manual' },
        ],
      },
      { key: 'note', name: 'Заметка', type: 'text', access: 'rw' },
      { key: 'temperature', name: 'Температура', type: 'sensor', access: 'r' },
    ],
    bindings: [
      {
        id: 'b-number',
        capabilityKey: 'level',
        direction: 'write',
        provider: 'vuesp',
        deviceId: 'kc868-a6',
        entityKey: 'device.output.1',
      },
      {
        id: 'b-enum',
        capabilityKey: 'mode',
        direction: 'write',
        provider: 'vuesp',
        deviceId: 'kc868-a6',
        entityKey: 'device.output.2',
      },
      {
        id: 'b-text',
        capabilityKey: 'note',
        direction: 'write',
        provider: 'vuesp',
        deviceId: 'kc868-a6',
        entityKey: 'sensor.temp',
      },
    ],
    expose: { ha: true },
  });

  const level = await service.execute({ logicalId: 'multi', capability: 'level', value: 7 });
  assert.equal(level.status, 'accepted');
  assert.equal(level.value, 7);
  assert.equal(calls.at(-1)?.value, 7);

  const tooHigh = await service.execute({ logicalId: 'multi', capability: 'level', value: 11 });
  assert.equal(tooHigh.status, 'failed');
  assert.equal(tooHigh.error?.code, 'invalid_value');
  const notNumber = await service.execute({ logicalId: 'multi', capability: 'level', value: '7' });
  assert.equal(notNumber.error?.code, 'invalid_value');

  const mode = await service.execute({ logicalId: 'multi', capability: 'mode', value: 'manual' });
  assert.equal(mode.status, 'accepted');
  const badMode = await service.execute({ logicalId: 'multi', capability: 'mode', value: 'turbo' });
  assert.equal(badMode.error?.code, 'invalid_value');

  const note = await service.execute({ logicalId: 'multi', capability: 'note', value: 'hello' });
  assert.equal(note.status, 'accepted');
  const badNote = await service.execute({ logicalId: 'multi', capability: 'note', value: 42 });
  assert.equal(badNote.error?.code, 'invalid_value');

  const sensor = await service.execute({ logicalId: 'multi', capability: 'temperature', value: 20 });
  assert.equal(sensor.status, 'failed');
  assert.equal(sensor.error?.code, 'read_only');

  await service.create(deviceInput({
    logicalId: 'no-write',
    bindings: [{
      id: 'b-read',
      capabilityKey: 'power',
      direction: 'read',
      provider: 'vuesp',
      deviceId: 'kc868-a6',
      entityKey: 'device.output.1',
    }],
  }));
  const noBinding = await service.execute({ logicalId: 'no-write', capability: 'power', value: true });
  assert.equal(noBinding.status, 'failed');
  assert.equal(noBinding.error?.code, 'no_binding');

  await assert.rejects(() => service.execute({
    logicalId: 'missing',
    capability: 'power',
    value: true,
  }), /Logical device not found/);
});

test('execute fans out across bindings and aggregates statuses', async () => {
  const outcomes = new Map<string, IActionResult['status']>([
    ['device.output.1', 'confirmed'],
    ['device.output.2', 'accepted'],
  ]);
  const { service } = setup(input => {
    const status = outcomes.get(input.entityKey) ?? 'failed';
    return resultFor(input, status, status === 'failed'
      ? { error: { code: 'offline', message: 'Device is offline', at: 1 } }
      : {});
  });
  await service.create({
    logicalId: 'dual',
    name: 'Двойное реле',
    aliases: [],
    capabilities: [{ key: 'power', name: 'Питание', type: 'on_off', access: 'rw' }],
    bindings: [
      {
        id: 'b1',
        capabilityKey: 'power',
        direction: 'write',
        provider: 'vuesp',
        deviceId: 'kc868-a6',
        entityKey: 'device.output.1',
      },
      {
        id: 'b2',
        capabilityKey: 'power',
        direction: 'write',
        provider: 'vuesp',
        deviceId: 'kc868-a6',
        entityKey: 'device.output.2',
      },
    ],
    expose: { ha: true },
  });

  const mixed = await service.execute({
    logicalId: 'dual',
    capability: 'power',
    value: true,
    requestId: 'fan',
  });
  assert.equal(mixed.status, 'accepted');
  assert.deepEqual(mixed.results.map(item => item.requestId), ['fan:b1', 'fan:b2']);
  outcomes.set('device.output.1', 'confirmed');
  outcomes.set('device.output.2', 'confirmed');
  const confirmed = await service.execute({ logicalId: 'dual', capability: 'power', value: true });
  assert.equal(confirmed.status, 'confirmed');

  outcomes.set('device.output.1', 'confirmed');
  outcomes.set('device.output.2', 'failed');
  const partial = await service.execute({ logicalId: 'dual', capability: 'power', value: true });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.error?.code, 'partial');
  assert.equal(partial.results[0]?.status, 'confirmed');
  assert.equal(partial.results[1]?.status, 'failed');
  assert.equal(partial.results[1]?.error, 'Device is offline');

  outcomes.set('device.output.1', 'failed');
  outcomes.set('device.output.2', 'failed');
  const failed = await service.execute({ logicalId: 'dual', capability: 'power', value: true });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, 'offline');

  outcomes.set('device.output.1', 'timeout');
  outcomes.set('device.output.2', 'timeout');
  const timeout = await service.execute({ logicalId: 'dual', capability: 'power', value: true });
  assert.equal(timeout.status, 'timeout');
  assert.equal(timeout.results.every(item => item.status === 'timeout'), true);
});

test('execute reports offline through the real ActionService', async () => {
  const objects = new ObjectRegistry();
  objects.upsertDevice({
    deviceId: 'offline-device',
    source: 'vuesp',
    name: 'Offline',
    ip: '192.168.1.60',
    online: false,
  });
  objects.syncEntities('offline-device', [entity('offline-device', 'device.output.1', 'Реле')]);
  const target: IActionTarget = {
    async execute() {
      return { commands: [] };
    },
  };
  const actions = new ActionService({ registry: objects, target });
  const service = new LogicalService({ objects, actions, storeModel: createMemoryStoreModel() });
  await service.create({
    logicalId: 'offline-relay',
    name: 'Офлайн реле',
    aliases: [],
    capabilities: [{ key: 'power', name: 'Питание', type: 'on_off', access: 'rw' }],
    bindings: [{
      id: 'b',
      capabilityKey: 'power',
      direction: 'write',
      provider: 'vuesp',
      deviceId: 'offline-device',
      entityKey: 'device.output.1',
    }],
    expose: { ha: true },
  });

  const result = await service.execute({
    logicalId: 'offline-relay',
    capability: 'power',
    value: true,
  });
  assert.equal(result.status, 'failed');
  assert.equal(result.error?.code, 'offline');
  assert.equal(result.error?.message, 'Device is offline');
});

test('raw listing, consumed targets and voice visibility expose the right devices', async () => {
  const { service } = setup();
  const raw = service.listRaw();
  assert.equal(raw.length, 1);
  assert.equal(raw[0]?.deviceId, 'kc868-a6');
  assert.equal(raw[0]?.source, 'vuesp');
  const relay = raw[0]?.entities.find(item => item.key === 'device.output.1');
  assert.equal(relay?.writable, true);
  assert.equal(relay?.available, true);
  assert.equal(relay?.value, false);
  const sensor = raw[0]?.entities.find(item => item.key === 'sensor.temp');
  assert.equal(sensor?.writable, false);
  assert.equal(sensor?.value, 22.5);

  await service.create(deviceInput());
  await service.create(deviceInput({
    logicalId: 'hidden-relay',
    name: 'Скрытое реле',
    bindings: [{
      id: 'binding-2',
      capabilityKey: 'power',
      direction: 'read',
      provider: 'vuesp',
      deviceId: 'kc868-a6',
      entityKey: 'device.output.2',
    }],
    expose: { ha: false },
  }));

  assert.deepEqual(await service.consumedRawTargets(), [
    { deviceId: 'kc868-a6', entityKey: 'device.output.1' },
    { deviceId: 'kc868-a6', entityKey: 'device.output.2' },
  ]);
  const voice = await service.listForVoice();
  assert.deepEqual(voice.map((device: ILogicalDeviceView) => device.logicalId), ['kitchen-relay']);
});
