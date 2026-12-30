import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ObjectRegistry, type IEntity, type IGetChannel, type ISetChannel } from '@core/application/objectRegistry.ts';
import { mapSnapshotToEntities, type IHaEntity, type IVoiceSnapshot } from '@server/modules/voice/mapping.ts';
import { createVoiceCatalog } from '@server/modules/voice/service.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

const read = (value: unknown, display?: unknown): IGetChannel => ({
  value,
  ...(display === undefined ? {} : { display }),
  status: 'live',
  updatedAt: 1,
  lastChanged: 1,
});

const write = (constraints: NonNullable<ISetChannel['constraints']> = {}): ISetChannel => ({
  kind: 'native',
  pending: false,
  status: 'idle',
  ack: 'state',
  queue: false,
  constraints,
});

const entity = (
  key: string,
  name: string,
  overrides: Partial<IEntity> = {},
): IEntity => ({
  id: `dev-1/${key}`,
  deviceId: 'dev-1',
  key,
  name,
  type: 'info',
  entityType: 'sensor',
  available: true,
  ...overrides,
});

const mapOne = (entities: IEntity[], device: { deviceId: string; name: string; area?: string } = {
  deviceId: 'dev-1',
  name: 'Controller',
}): IHaEntity[] => {
  const snapshot: IVoiceSnapshot = {
    devices: [{
      deviceId: device.deviceId,
      name: device.name,
      online: true,
      entities,
    }],
  };
  return mapSnapshotToEntities(snapshot, device.area ? { [device.deviceId]: device.area } : {});
};

const byName = (entities: IHaEntity[], name: string): IHaEntity => {
  const found = entities.find(item => item.name === name);
  assert.ok(found, `entity ${name} not mapped; got ${entities.map(item => item.name).join(', ')}`);
  return found;
};

test('maps a bulb button to a boolean light and a dimmer to a scaled light', () => {
  const mapped = mapOne([
    entity('light.kitchen', 'Свет на кухне', {
      type: 'button',
      entityType: 'switch',
      icon: 'mdi:lightbulb',
      get: read(true),
      set: write(),
    }),
    entity('light.dimmer', 'Светильник', {
      type: 'dimmer',
      entityType: 'number',
      icon: 'mdi:bulb',
      get: read(15),
      set: write({ min: 10, max: 20, step: 1 }),
    }),
    entity('light.off', 'Выключенная лампа', {
      type: 'dimmer',
      entityType: 'number',
      icon: 'mdi:bulb',
      get: read(0),
      set: write({ min: 0, max: 100, step: 1 }),
    }),
  ]);

  const button = byName(mapped, 'Свет на кухне');
  assert.equal(button.domain, 'light');
  assert.equal(button.state, 'on');
  assert.deepEqual(button.attributes, { brightness: '255', brightness_pct: '100' });
  assert.deepEqual(button.write, { deviceId: 'dev-1', entityKey: 'light.kitchen', kind: 'bool' });
  assert.equal(button.id, 'light.dev_1_light_kitchen');
  assert.equal(button.objectId, 'dev_1_light_kitchen');

  const dimmer = byName(mapped, 'Светильник');
  assert.equal(dimmer.domain, 'light');
  assert.equal(dimmer.state, 'on');
  // 15 in 10..20 is 50%, which is 128/255 in Home Assistant brightness.
  assert.deepEqual(dimmer.attributes, { brightness: '128', brightness_pct: '50' });
  assert.deepEqual(dimmer.write, {
    deviceId: 'dev-1',
    entityKey: 'light.dimmer',
    kind: 'number',
    min: 10,
    max: 20,
    step: 1,
  });

  const off = byName(mapped, 'Выключенная лампа');
  assert.equal(off.domain, 'light');
  assert.equal(off.state, 'off');
  assert.deepEqual(off.attributes, { brightness: null });
});

test('maps sockets and plugs to switches', () => {
  const mapped = mapOne([
    entity('socket.coffee', 'Кофемашина', {
      type: 'switch',
      entityType: 'switch',
      icon: 'mdi:socket',
      get: read(0),
      set: write(),
    }),
    entity('socket.plug', 'Plug', {
      type: 'button',
      entityType: 'switch',
      icon: 'mdi:power-plug',
      get: read(true),
      set: write(),
    }),
  ]);

  const coffee = byName(mapped, 'Кофемашина');
  assert.equal(coffee.domain, 'switch');
  assert.equal(coffee.state, 'off');
  assert.deepEqual(coffee.attributes, {});
  assert.deepEqual(coffee.write, { deviceId: 'dev-1', entityKey: 'socket.coffee', kind: 'bool' });

  const plug = byName(mapped, 'Plug');
  assert.equal(plug.domain, 'switch');
  assert.equal(plug.state, 'on');
});

test('maps read-only temperature, humidity and binary sensors', () => {
  const mapped = mapOne([
    entity('sensor.temp', 'Температура на улице', { get: read(12.5, '12.5 °C') }),
    entity('sensor.snow', 'Snow sensor', { get: read(-4) }),
    entity('sensor.humidity', 'Влажность в спальне', { get: read(48.5) }),
    entity('sensor.door', 'Датчик двери', { get: read('open') }),
    entity('sensor.motion', 'Движение в коридоре', { get: read('0') }),
  ]);

  const temperature = byName(mapped, 'Температура на улице');
  assert.equal(temperature.domain, 'sensor');
  assert.equal(temperature.state, '12.5');
  assert.deepEqual(temperature.attributes, { unit_of_measurement: '°C', device_class: 'temperature' });

  const snow = byName(mapped, 'Snow sensor');
  assert.equal(snow.domain, 'sensor');
  assert.equal(snow.state, '-4');
  assert.equal(snow.attributes.device_class, 'temperature');

  const humidity = byName(mapped, 'Влажность в спальне');
  assert.equal(humidity.domain, 'sensor');
  assert.equal(humidity.state, '48.5');
  assert.deepEqual(humidity.attributes, { unit_of_measurement: '%', device_class: 'humidity' });

  const door = byName(mapped, 'Датчик двери');
  assert.equal(door.domain, 'binary_sensor');
  assert.equal(door.state, 'on');
  assert.deepEqual(door.attributes, { device_class: 'door' });

  const motion = byName(mapped, 'Движение в коридоре');
  assert.equal(motion.domain, 'binary_sensor');
  assert.equal(motion.state, 'off');
  assert.deepEqual(motion.attributes, { device_class: 'motion' });
});

test('maps open/close lists to covers and valves, pairing a numeric position sibling', () => {
  const items = [
    { name: 'Открыть', value: 'open' },
    { name: 'Закрыть', value: 'close' },
  ];
  const mapped = mapOne([
    entity('curtain.command', 'Шторы в гостиной', {
      type: 'list',
      entityType: 'select',
      icon: 'mdi:curtains',
      get: read('open'),
      set: write({ items }),
    }),
    entity('curtain.position', 'Позиция штор', {
      type: 'dimmer',
      entityType: 'number',
      get: read(40),
      set: write({ min: 0, max: 100, step: 5 }),
    }),
    entity('valve', 'Клапан полива', {
      type: 'list',
      entityType: 'select',
      icon: 'mdi:valve',
      get: read('close'),
      set: write({ items }),
    }),
  ]);

  const cover = byName(mapped, 'Шторы в гостиной');
  assert.equal(cover.domain, 'cover');
  assert.equal(cover.state, 'open');
  assert.deepEqual(cover.attributes, { current_position: '40', device_class: 'curtain' });
  assert.deepEqual(cover.write, {
    deviceId: 'dev-1',
    entityKey: 'curtain.command',
    kind: 'enum',
    openValue: 'open',
    closeValue: 'close',
  });
  assert.deepEqual(cover.position, {
    deviceId: 'dev-1',
    entityKey: 'curtain.position',
    kind: 'number',
    min: 0,
    max: 100,
    step: 5,
  });

  // The sibling position is consumed by the cover and is not mapped again.
  assert.equal(mapped.some(item => item.sourceKey === 'curtain.position'), false);
  assert.equal(mapped.length, 2);

  const valve = byName(mapped, 'Клапан полива');
  assert.equal(valve.domain, 'valve');
  assert.equal(valve.state, 'closed');
  assert.deepEqual(valve.attributes, {});
  assert.deepEqual(valve.write, {
    deviceId: 'dev-1',
    entityKey: 'valve',
    kind: 'enum',
    openValue: 'open',
    closeValue: 'close',
  });
});

test('maps a numeric cover tile directly to a cover with a position target', () => {
  const mapped = mapOne([
    entity('shutter', 'Рольставни', {
      type: 'dimmer',
      entityType: 'number',
      get: read(25),
      set: write({ min: 0, max: 100, step: 1 }),
    }),
  ]);

  const shutter = byName(mapped, 'Рольставни');
  assert.equal(shutter.domain, 'cover');
  assert.equal(shutter.state, 'open');
  assert.deepEqual(shutter.attributes, { current_position: '25', device_class: 'window_blind' });
  assert.deepEqual(shutter.position, {
    deviceId: 'dev-1',
    entityKey: 'shutter',
    kind: 'number',
    min: 0,
    max: 100,
    step: 1,
  });
});

test('does not map climate-like controls or unknown entities', () => {
  const mapped = mapOne([
    entity('climate.mode', 'Климат в спальне', {
      type: 'list',
      entityType: 'select',
      get: read('heat'),
      set: write({
        items: [
          { name: 'Heat', value: 'heat' },
          { name: 'Cool', value: 'cool' },
        ],
      }),
    }),
    entity('note', 'Заметка', {
      type: 'text',
      entityType: 'text',
      get: read('hello'),
    }),
    entity('mystery', 'Mystery', {
      type: 'info',
      entityType: 'sensor',
      get: read('abc'),
    }),
    entity('writable.unknown', 'Writable text', {
      type: 'text',
      entityType: 'text',
      get: read('x'),
      set: write(),
    }),
  ]);

  assert.deepEqual(mapped, []);
});

test('produces unique names and ids within a device and falls back to the device name', () => {
  const mapped = mapOne([
    entity('light.one', 'Свет', {
      type: 'button',
      entityType: 'switch',
      icon: 'mdi:lightbulb',
      get: read(true),
      set: write(),
    }),
    entity('light.two', 'Свет', {
      type: 'button',
      entityType: 'switch',
      icon: 'mdi:lightbulb',
      get: read(false),
      set: write(),
    }),
    entity('relay_1', 'relay_1', {
      type: 'button',
      entityType: 'switch',
      icon: 'mdi:lightbulb',
      get: read(true),
      set: write(),
    }),
    entity('relay_2', 'relay_2', {
      type: 'button',
      entityType: 'switch',
      icon: 'mdi:lightbulb',
      get: read(true),
      set: write(),
    }),
  ], { deviceId: 'dev-1', name: 'Kitchen panel' });

  const names = mapped.map(item => item.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes('Свет'));
  assert.ok(names.includes('Свет (light.two)'));
  assert.equal(names.filter(name => name.startsWith('Kitchen panel')).length, 2);

  const ids = mapped.map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(mapped.map(item => item.objectId)).size, mapped.length);
});

test('createVoiceCatalog resolves area names from assignments and ignores bad references', async () => {
  const registry = new ObjectRegistry();
  const light = (key: string, deviceId: string): IEntity => ({
    id: `${deviceId}/${key}`,
    deviceId,
    key,
    name: 'Свет',
    type: 'button',
    entityType: 'switch',
    icon: 'mdi:lightbulb',
    available: true,
    get: read(true),
    set: write(),
  });

  registry.upsertDevice({ deviceId: 'dev-1', name: 'Kitchen', ip: '192.0.2.1', online: true });
  registry.syncEntities('dev-1', [light('light.one', 'dev-1')]);
  registry.upsertDevice({ deviceId: 'dev-2', name: 'Living room', ip: '192.0.2.2', online: true });
  registry.syncEntities('dev-2', [light('light.two', 'dev-2')]);
  registry.upsertDevice({ deviceId: 'dev-3', name: 'Attic', ip: '192.0.2.3', online: true });
  registry.syncEntities('dev-3', [light('light.three', 'dev-3')]);

  const stores: Record<string, Array<Record<string, unknown>>> = {
    areas: [
      { id: 1, name: 'Кухня' },
      { id: 2, name: 'Гостиная' },
      { id: 3, name: '   ' },
    ],
    areaAssignments: [
      { id: 1, areaId: 1, targetId: 'dev-1' },
      { id: 2, areaId: '2', targetId: 'dev-2' },
      { id: 3, areaId: 99, targetId: 'dev-3' },
      { id: 4, areaId: 1, targetId: 123 },
    ],
  };
  const storeModel = ((key: string) => ({
    getAll: async () => stores[key] ?? [],
  })) as unknown as TStoreModelFactory;

  const catalog = createVoiceCatalog({ objects: registry, storeModel });
  const mapped = await catalog();
  const baseEntities = mapped.filter(item => item.deviceId !== 'hub-system');
  const areaByDevice = new Map(baseEntities.map(item => [item.deviceId, item.area]));

  assert.equal(areaByDevice.get('dev-1'), 'Кухня');
  assert.equal(areaByDevice.get('dev-2'), 'Гостиная');
  assert.equal(areaByDevice.get('dev-3'), '');
  assert.equal(baseEntities.length, 3);
  assert.ok(mapped.some(item => item.deviceId === 'hub-system'));
});
