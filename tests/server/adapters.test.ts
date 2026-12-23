import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { AdapterManager } from '@server/modules/adapters/application/adapterManager.ts';
import type { IAdapterEvent, IDeviceAdapter, IDeviceDescriptor } from '@core/application/deviceAdapter.ts';
import { MqttAdapter, type IMqttTransport } from '@server/modules/adapters/application/mqttAdapter.ts';
import { ModbusAdapter, type IModbusTransport } from '@server/modules/adapters/application/modbusAdapter.ts';

class FakeMqtt implements IMqttTransport {
  handler: ((topic: string, payload: string) => void) | undefined;
  published: Array<{ topic: string; payload: string }> = [];
  connected = false;

  async connect() { this.connected = true; }
  async subscribe() {}
  async publish(topic: string, payload: string) { this.published.push({ topic, payload }); }
  onMessage(handler: (topic: string, payload: string) => void) { this.handler = handler; return () => { this.handler = undefined; }; }
  async close() { this.connected = false; }
}

class FakeModbus implements IModbusTransport {
  written: Array<{ unit: number; address: number; values: number[] }> = [];
  async read() { return [42]; }
  async write(unit: number, address: number, values: number[]) { this.written.push({ unit, address, values }); }
}

test('MQTT adapter normalizes state and publishes commands', async () => {
  const transport = new FakeMqtt();
  const adapter = new MqttAdapter(transport, {
    devices: [{
      deviceId: 'mqtt-1',
      name: 'MQTT sensor',
      stateTopic: 'home/sensor',
      commandTopic: 'home/sensor/set',
      entities: [{ key: 'temp', name: 'Temperature', type: 'info', entityType: 'sensor', statePath: 'temp' }],
    }],
  });
  const registry = new ObjectRegistry();
  const manager = new AdapterManager(registry);
  manager.register(adapter);
  await manager.startAll();
  transport.handler?.('home/sensor', JSON.stringify({ temp: 21.5 }));
  await new Promise(resolve => setTimeout(resolve, 0));

  const entity = registry.getEntity('mqtt-1', 'temp');
  assert.equal(entity?.get?.value, 21.5);
  assert.equal(entity?.get?.status, 'live');
  assert.equal(await manager.execute('mqtt-1', 'temp', 22, 'r1').then(result => result.ok), true);
  assert.deepEqual(JSON.parse(transport.published[0]!.payload), { entity: 'temp', value: 22 });
  await manager.stopAll();
});

test('Modbus adapter polls scaled registers and writes them back', async () => {
  const transport = new FakeModbus();
  const adapter = new ModbusAdapter(transport, {
    pollIntervalMs: 60_000,
    devices: [{
      deviceId: 'modbus-1',
      name: 'Modbus sensor',
      unit: 1,
      registers: [{ key: 'temp', name: 'Temperature', type: 'info', entityType: 'sensor', address: 10, scale: 0.1 }],
    }],
  });
  const registry = new ObjectRegistry();
  const manager = new AdapterManager(registry);
  manager.register(adapter);
  await manager.startAll();
  assert.equal(registry.getEntity('modbus-1', 'temp')?.get?.value, 4.2);
  assert.equal(await manager.execute('modbus-1', 'temp', 5, 'r2').then(result => result.ok), true);
  assert.deepEqual(transport.written[0], { unit: 1, address: 10, values: [50] });
  await manager.stopAll();
});

class QueuedAdapter implements IDeviceAdapter {
  readonly id = 'queued';
  readonly protocol = 'test';
  readonly mode = 'push' as const;
  calls: string[] = [];
  active = 0;
  maxActive = 0;
  hang = false;

  async start() {}
  async stop() {}
  async health() { return { status: 'ready' as const, updatedAt: Date.now() }; }
  async listDevices() {
    return [{
      deviceId: 'queue-device',
      name: 'Queued device',
      protocol: 'test',
      online: true,
      entities: [{ key: 'power', name: 'Power', type: 'button', value: 0 }],
    }];
  }
  async execute(command: { requestId: string }) {
    this.calls.push(command.requestId);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    try {
      if (this.hang) return await new Promise<never>(() => undefined);
      await new Promise(resolve => setTimeout(resolve, 15));
      return { ok: true };
    } finally {
      this.active -= 1;
    }
  }
  onEvent() { return () => undefined; }
}

test('adapter queue serializes commands and rejects overflow', async () => {
  const adapter = new QueuedAdapter();
  const manager = new AdapterManager(new ObjectRegistry(), { queueLimit: 1, executeTimeoutMs: 200 });
  manager.register(adapter);
  await manager.startAll();

  const first = manager.execute('queue-device', 'power', 1, 'r1');
  const second = manager.execute('queue-device', 'power', 1, 'r2');
  const third = await manager.execute('queue-device', 'power', 1, 'r3');
  assert.equal(third.ok, false);
  assert.match(third.error ?? '', /queue is full/i);

  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map(result => result.ok), [true, true]);
  assert.equal(adapter.maxActive, 1);
  assert.deepEqual(adapter.calls, ['r1', 'r2']);

  const stats = manager.queueStats();
  assert.equal(stats.completed, 2);
  assert.equal(stats.rejected, 1);
  assert.equal(stats.pending, 0);
  assert.equal(stats.inFlight, 0);
  await manager.stopAll();
});

test('adapter commands time out instead of hanging the queue', async () => {
  const adapter = new QueuedAdapter();
  adapter.hang = true;
  const manager = new AdapterManager(new ObjectRegistry(), { queueLimit: 4, executeTimeoutMs: 20 });
  manager.register(adapter);
  await manager.startAll();

  const result = await manager.execute('queue-device', 'power', 1, 'slow');
  assert.equal(result.ok, false);
  assert.match(result.error ?? '', /timed out/);
  assert.equal(manager.queueStats().timedOut, 1);
  await manager.stopAll();
});

class DescriptorAdapter implements IDeviceAdapter {
  readonly id = 'descriptor';
  readonly protocol = 'test';
  readonly mode = 'push' as const;

  async start() {}
  async stop() {}
  async health() { return { status: 'ready' as const, updatedAt: Date.now() }; }
  async listDevices() {
    return [{
      deviceId: 'descriptor-device',
      name: 'Descriptor device',
      protocol: 'test',
      online: true,
      entities: [
        {
          key: 'battery',
          name: 'Battery',
          type: 'info',
          entityType: 'sensor',
          writable: false,
          value: 80,
          display: '80 %',
        },
        {
          key: 'brightness',
          name: 'Brightness',
          type: 'dimmer',
          entityType: 'dimmer',
          writable: true,
          ack: 'state' as const,
          queue: true,
          value: 40,
          constraints: { min: 0, max: 100, step: 5, unit: '%' },
        },
        {
          key: 'toggle',
          name: 'Toggle',
          type: 'button',
          value: 0,
        },
      ],
    }];
  }
  async execute() { return { ok: true }; }
  onEvent() { return () => undefined; }
}

test('adapter manager maps writable, ack and constraints into registry entities', async () => {
  const registry = new ObjectRegistry();
  const manager = new AdapterManager(registry);
  manager.register(new DescriptorAdapter());
  await manager.startAll();

  const readonly = registry.getEntity('descriptor-device', 'battery');
  assert.ok(readonly);
  assert.equal(readonly.set, undefined);
  assert.equal(readonly.get?.value, 80);
  assert.equal(readonly.get?.display, '80 %');

  const brightness = registry.getEntity('descriptor-device', 'brightness');
  assert.deepEqual(brightness?.set, {
    kind: 'native',
    pending: false,
    status: 'idle',
    ack: 'state',
    queue: true,
    constraints: { min: 0, max: 100, step: 5, unit: '%' },
  });

  const toggle = registry.getEntity('descriptor-device', 'toggle');
  assert.deepEqual(toggle?.set, {
    kind: 'native',
    pending: false,
    status: 'idle',
    ack: 'none',
    queue: false,
  });

  await manager.stopAll();
});

const descriptor = (deviceId: string): IDeviceDescriptor => ({
  deviceId,
  name: `Phone ${deviceId}`,
  protocol: 'phone',
  ip: '192.0.2.60',
  online: true,
  entities: [{ key: 'battery', name: 'Battery', type: 'info', entityType: 'sensor', value: 80 }],
});

class MutableAdapter implements IDeviceAdapter {
  readonly id = 'phone';
  readonly protocol = 'phone';
  readonly mode = 'push' as const;
  devices: IDeviceDescriptor[];
  private handler: ((event: IAdapterEvent) => void) | undefined;

  constructor(devices: IDeviceDescriptor[]) {
    this.devices = devices;
  }

  async start() {}
  async stop() {}
  async health() { return { status: 'ready' as const, updatedAt: Date.now() }; }
  async listDevices() { return this.devices; }
  async execute() { return { ok: true }; }
  onEvent(handler: (event: IAdapterEvent) => void) {
    this.handler = handler;
    return () => {
      if (this.handler === handler) this.handler = undefined;
    };
  }
  notify(deviceId: string) {
    this.handler?.({ type: 'device', deviceId, at: Date.now() });
  }
}

const waitFor = async (check: () => boolean, label: string): Promise<void> => {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 1000) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

test('adapter sync tags source and removes stale devices of that adapter only', async () => {
  const registry = new ObjectRegistry();
  registry.restore({
    schemaVersion: 1,
    savedAt: 1,
    devices: [
      {
        deviceId: '1001',
        source: 'adapter:phone',
        name: 'Restored phone',
        ip: '192.0.2.61',
        online: false,
        lastSeen: 1,
        entities: [{
          id: '1001/battery',
          deviceId: '1001',
          key: 'battery',
          name: 'Battery',
          type: 'info',
          entityType: 'sensor',
          available: false,
          get: { value: 10, status: 'stale', updatedAt: 1, lastChanged: 1 },
        }],
      },
      {
        deviceId: 'uuid-vuesp',
        source: 'vuesp',
        name: 'Vuesp device',
        ip: '192.0.2.1',
        online: true,
        lastSeen: 1,
        entities: [],
      },
      {
        deviceId: '1003',
        source: 'adapter:other',
        name: 'Other adapter phone',
        ip: '192.0.2.62',
        online: true,
        lastSeen: 1,
        entities: [],
      },
    ],
  });

  const adapter = new MutableAdapter([descriptor('1002')]);
  const manager = new AdapterManager(registry);
  manager.register(adapter);
  try {
    await manager.startAll();

    assert.equal(registry.getDevice('1001'), null);
    assert.equal(registry.getEntity('1001', 'battery'), null);
    assert.equal(registry.getDevice('1002')?.source, 'adapter:phone');
    assert.equal(registry.getEntity('1002', 'battery')?.get?.value, 80);
    assert.equal(manager.assignments()['1002'], 'phone');
    assert.equal(manager.assignments()['1001'], undefined);
    assert.equal(registry.getDevice('uuid-vuesp')?.source, 'vuesp');
    assert.equal(registry.getDevice('1003')?.source, 'adapter:other');

    adapter.devices = [descriptor('1004')];
    adapter.notify('1004');
    await waitFor(
      () => registry.getDevice('1004') !== null && registry.getDevice('1002') === null,
      'adapter resync',
    );

    assert.equal(registry.getEntity('1002', 'battery'), null);
    assert.equal(registry.getDevice('1004')?.source, 'adapter:phone');
    assert.equal(registry.getEntity('1004', 'battery')?.get?.value, 80);
    assert.equal(registry.getDevice('uuid-vuesp')?.source, 'vuesp');
    assert.equal(registry.getDevice('1003')?.source, 'adapter:other');
  } finally {
    await manager.stopAll();
  }
});
