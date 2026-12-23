import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { AdapterManager } from '@server/modules/adapters/application/adapterManager.ts';
import {
  PhoneAdapter,
  type IPhoneAdapterOptions,
  type IPhoneTransport,
} from '@server/modules/adapters/application/phoneAdapter.ts';

const DEVICE_ID = '1001';

const tick = (ms = 15) => new Promise<void>(resolve => setTimeout(resolve, ms));

class FakeTransport implements IPhoneTransport {
  sent: string[] = [];
  isClosed = false;
  private messageHandler?: (text: string) => void;
  private closeHandler?: () => void;

  sendText(text: string): void {
    if (this.isClosed) throw new Error('Transport is closed');
    this.sent.push(text);
  }

  onMessage(handler: (text: string) => void): () => void {
    this.messageHandler = handler;
    return () => {
      if (this.messageHandler === handler) this.messageHandler = undefined;
    };
  }

  onClose(handler: () => void): () => void {
    this.closeHandler = handler;
    return () => {
      if (this.closeHandler === handler) this.closeHandler = undefined;
    };
  }

  close(): void {
    this.isClosed = true;
  }

  emit(text: string): void {
    this.messageHandler?.(text);
  }

  emitClose(): void {
    this.closeHandler?.();
  }

  parsed(): Array<Record<string, unknown>> {
    return this.sent.map(line => JSON.parse(line) as Record<string, unknown>);
  }

  last(): Record<string, unknown> {
    const raw = this.sent.at(-1);
    assert.ok(raw, 'expected at least one sent message');
    return JSON.parse(raw) as Record<string, unknown>;
  }
}

const createFixture = async (options: IPhoneAdapterOptions = {}) => {
  const adapter = new PhoneAdapter(options);
  const registry = new ObjectRegistry();
  const manager = new AdapterManager(registry);
  manager.register(adapter);
  await manager.startAll();
  const transport = new FakeTransport();
  adapter.attachTransport(transport, { remoteAddress: '192.0.2.55' });
  return { adapter, registry, manager, transport };
};

const sayHello = async (transport: FakeTransport, message: Record<string, unknown> = {}) => {
  transport.emit(JSON.stringify({
    type: 'hello',
    deviceId: '1001',
    name: 'Pixel 8',
    model: 'Pixel 8 Pro',
    ...message,
  }));
  await tick();
};

test('phone hello registers a device with entity metadata', async () => {
  const { adapter, registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport);

    assert.deepEqual(transport.last(), {
      type: 'hello_ack',
      deviceId: DEVICE_ID,
      name: 'Pixel 8',
    });

    const device = registry.getDevice(DEVICE_ID);
    assert.ok(device);
    assert.equal(device.name, 'Pixel 8');
    assert.equal(device.ip, '192.0.2.55');
    assert.equal(device.online, true);

    const errors: string[] = [];
    for (const key of ['battery_level', 'battery_charging', 'battery_temperature', 'wifi_rssi', 'light']) {
      if (registry.getEntity(DEVICE_ID, key)?.set) errors.push(key);
    }
    assert.deepEqual(errors, [], 'readonly entities must not expose set');

    const brightness = registry.getEntity(DEVICE_ID, 'screen_brightness');
    assert.ok(brightness);
    assert.equal(brightness.type, 'dimmer');
    assert.equal(brightness.entityType, 'dimmer');
    assert.deepEqual(brightness.set, {
      kind: 'native',
      pending: false,
      status: 'idle',
      ack: 'state',
      queue: false,
      constraints: { min: 0, max: 100, step: 1, unit: '%' },
    });

    for (const [key, type] of [['tts', 'input'], ['message', 'input']] as const) {
      const entity = registry.getEntity(DEVICE_ID, key);
      assert.ok(entity, `missing ${key}`);
      assert.equal(entity.type, type);
      assert.equal(entity.entityType, 'text');
      assert.deepEqual(entity.set, {
        kind: 'native',
        pending: false,
        status: 'idle',
        ack: 'none',
        queue: false,
      });
    }

    const devices = await adapter.listDevices();
    assert.equal(devices.length, 1);
    assert.equal(devices[0]!.entities.length, 8);
  } finally {
    await manager.stopAll();
  }
});

test('phone telemetry updates values and displays in the registry', async () => {
  const { registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport);

    transport.emit(JSON.stringify({
      type: 'telemetry',
      at: 1_700_000_000_000,
      system: {
        battery: { level: 98, charging: true, temperatureC: 28 },
        screen: { brightness: 36 },
        network: { wifiRssiDbm: -35 },
        lastTts: 'Привет мир',
        lastMessage: 'Сообщение',
      },
      sensors: { light: 120 },
    }));
    await tick();

    const level = registry.getEntity(DEVICE_ID, 'battery_level');
    assert.equal(level?.get?.value, 98);
    assert.equal(level?.get?.display, '98 %');
    assert.equal(level?.get?.status, 'live');

    const charging = registry.getEntity(DEVICE_ID, 'battery_charging');
    assert.equal(charging?.get?.value, true);
    assert.equal(charging?.get?.display, 'Да');

    const temperature = registry.getEntity(DEVICE_ID, 'battery_temperature');
    assert.equal(temperature?.get?.value, 28);
    assert.equal(temperature?.get?.display, '28.0 °C');

    const brightness = registry.getEntity(DEVICE_ID, 'screen_brightness');
    assert.equal(brightness?.get?.value, 36);
    assert.equal(brightness?.get?.display, '36 %');

    const rssi = registry.getEntity(DEVICE_ID, 'wifi_rssi');
    assert.equal(rssi?.get?.value, -35);
    assert.equal(rssi?.get?.display, '-35 dBm');

    const light = registry.getEntity(DEVICE_ID, 'light');
    assert.equal(light?.get?.value, 120);
    assert.equal(light?.get?.display, '120 lx');

    const tts = registry.getEntity(DEVICE_ID, 'tts');
    assert.equal(tts?.get?.value, 'Привет мир');
    assert.equal(tts?.get?.display, 'Привет мир');

    const message = registry.getEntity(DEVICE_ID, 'message');
    assert.equal(message?.get?.value, 'Сообщение');
    assert.equal(message?.get?.display, 'Сообщение');

    transport.emit(JSON.stringify({
      type: 'telemetry',
      system: { battery: { charging: false } },
    }));
    await tick();
    assert.equal(registry.getEntity(DEVICE_ID, 'battery_charging')?.get?.display, 'Нет');
    assert.equal(registry.getEntity(DEVICE_ID, 'battery_level')?.get?.value, 98);
  } finally {
    await manager.stopAll();
  }
});

test('phone commands are sent as JSON and acknowledged by command_result', async () => {
  const { registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport);

    const brightnessResult = manager.execute(DEVICE_ID, 'screen_brightness', 72, 'bright-1');
    await tick(5);
    assert.deepEqual(transport.last(), {
      type: 'command',
      requestId: 'bright-1',
      entityKey: 'screen_brightness',
      value: 72,
    });
    transport.emit(JSON.stringify({ type: 'command_result', requestId: 'bright-1', ok: true }));
    assert.deepEqual(await brightnessResult, { ok: true });
    await tick();
    const brightness = registry.getEntity(DEVICE_ID, 'screen_brightness');
    assert.equal(brightness?.get?.value, 72);
    assert.equal(brightness?.get?.display, '72 %');

    const ttsResult = manager.execute(DEVICE_ID, 'tts', 'Скажи привет', 'tts-1');
    await tick(5);
    assert.deepEqual(transport.last(), {
      type: 'command',
      requestId: 'tts-1',
      entityKey: 'tts',
      value: 'Скажи привет',
    });
    transport.emit(JSON.stringify({ type: 'command_result', requestId: 'tts-1', ok: true }));
    assert.deepEqual(await ttsResult, { ok: true });
    await tick();
    assert.equal(registry.getEntity(DEVICE_ID, 'tts')?.get?.value, 'Скажи привет');
    assert.equal(registry.getEntity(DEVICE_ID, 'tts')?.get?.display, 'Скажи привет');

    const messageResult = manager.execute(DEVICE_ID, 'message', 'Привет', 'msg-1');
    await tick(5);
    assert.deepEqual(transport.last(), {
      type: 'command',
      requestId: 'msg-1',
      entityKey: 'message',
      value: 'Привет',
    });
    transport.emit(JSON.stringify({ type: 'command_result', requestId: 'msg-1', ok: true }));
    assert.deepEqual(await messageResult, { ok: true });
    await tick();
    assert.equal(registry.getEntity(DEVICE_ID, 'message')?.get?.value, 'Привет');

    const failedResult = manager.execute(DEVICE_ID, 'screen_brightness', 10, 'bright-2');
    await tick(5);
    transport.emit(JSON.stringify({
      type: 'command_result',
      requestId: 'bright-2',
      ok: false,
      error: 'permission denied',
    }));
    assert.deepEqual(await failedResult, { ok: false, error: 'permission denied' });
    await tick();
    assert.equal(registry.getEntity(DEVICE_ID, 'screen_brightness')?.get?.value, 72);
  } finally {
    await manager.stopAll();
  }
});

test('phone adapter rejects readonly entities, unknown keys and invalid values', async () => {
  const { manager, transport } = await createFixture();
  try {
    await sayHello(transport);
    const sentBefore = transport.sent.length;

    const readonlyResult = await manager.execute(DEVICE_ID, 'battery_level', 50, 'ro-1');
    assert.equal(readonlyResult.ok, false);
    assert.match(readonlyResult.error ?? '', /not writable/i);

    const unknownResult = await manager.execute(DEVICE_ID, 'unknown_entity', 1, 'unknown-1');
    assert.equal(unknownResult.ok, false);
    assert.match(unknownResult.error ?? '', /not writable/i);

    const brightnessType = await manager.execute(DEVICE_ID, 'screen_brightness', '50', 'bad-1');
    assert.deepEqual(brightnessType, { ok: false, error: 'screen_brightness must be a number' });

    const ttsEmpty = await manager.execute(DEVICE_ID, 'tts', '', 'bad-2');
    assert.deepEqual(ttsEmpty, { ok: false, error: 'tts must be a non-empty string' });

    const ttsBlank = await manager.execute(DEVICE_ID, 'tts', '   ', 'bad-3');
    assert.deepEqual(ttsBlank, { ok: false, error: 'tts must be a non-empty string' });

    const messageType = await manager.execute(DEVICE_ID, 'message', 42, 'bad-4');
    assert.deepEqual(messageType, { ok: false, error: 'message must be a string' });

    assert.equal(transport.sent.length, sentBefore);
  } finally {
    await manager.stopAll();
  }
});

test('phone adapter times out a command without a response', async () => {
  const { manager, transport } = await createFixture({ commandTimeoutMs: 25 });
  try {
    await sayHello(transport);

    const result = await manager.execute(DEVICE_ID, 'tts', 'тишина', 'timeout-1');
    assert.equal(result.ok, false);
    assert.match(result.error ?? '', /timed out after 25ms/);
    assert.equal(transport.last().type, 'command');
    assert.equal(transport.last().requestId, 'timeout-1');
  } finally {
    await manager.stopAll();
  }
});

test('closing the transport marks the device offline and fails pending commands', async () => {
  const { adapter, registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport);
    transport.emit(JSON.stringify({ type: 'telemetry', system: { battery: { level: 50 } } }));
    await tick();

    const pending = manager.execute(DEVICE_ID, 'tts', 'пока', 'close-1');
    await tick(5);
    transport.emitClose();
    const result = await pending;
    assert.deepEqual(result, { ok: false, error: 'Device disconnected' });
    await tick();

    assert.equal(registry.getDevice(DEVICE_ID)?.online, false);
    assert.equal(registry.getEntity(DEVICE_ID, 'battery_level')?.get?.status, 'stale');
    assert.equal((await adapter.listDevices())[0]?.online, false);

    const offline = await manager.execute(DEVICE_ID, 'tts', 'поздно', 'offline-1');
    assert.deepEqual(offline, { ok: false, error: 'Device is offline' });
  } finally {
    await manager.stopAll();
  }
});

test('phone adapter replies to ping and tolerates malformed messages', async () => {
  const { manager, transport } = await createFixture();
  try {
    transport.emit('not json');
    assert.deepEqual(transport.last(), { type: 'error', error: 'Invalid JSON' });

    transport.emit('null');
    assert.deepEqual(transport.last(), { type: 'error', error: 'Message must be an object with a type' });

    transport.emit(JSON.stringify({ type: 'something_else' }));
    assert.deepEqual(transport.last(), { type: 'error', error: 'Unsupported message type: something_else' });

    transport.emit(JSON.stringify({ type: 'telemetry', system: {} }));
    assert.deepEqual(transport.last(), { type: 'error', error: 'hello is required before telemetry' });

    transport.emit(JSON.stringify({ type: 'ping' }));
    assert.deepEqual(transport.last(), { type: 'pong' });

    await sayHello(transport);
    assert.equal(transport.last().type, 'hello_ack');
  } finally {
    await manager.stopAll();
  }
});

test('switching deviceId on one transport moves the phone binding', async () => {
  const { adapter, registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport, { deviceId: '2001', name: 'Phone A' });
    transport.emit(JSON.stringify({ type: 'telemetry', system: { battery: { level: 80 } } }));
    await tick();

    await sayHello(transport, { deviceId: '2002', name: 'Phone B' });
    await tick();

    assert.equal(registry.getDevice('2001')?.online, false);
    assert.equal(registry.getEntity('2001', 'battery_level')?.get?.status, 'stale');
    assert.equal(registry.getDevice('2002')?.online, true);
    assert.equal((await adapter.listDevices()).find(device => device.deviceId === '2002')?.online, true);

    transport.emit(JSON.stringify({ type: 'telemetry', system: { battery: { level: 30 } } }));
    await tick();

    transport.emitClose();
    await tick();

    assert.equal(registry.getDevice('2002')?.online, false);
    assert.equal(registry.getEntity('2002', 'battery_level')?.get?.status, 'stale');
    assert.equal(registry.getDevice('2001')?.online, false);
    assert.equal(registry.getEntity('2001', 'battery_level')?.get?.status, 'stale');
  } finally {
    await manager.stopAll();
  }
});

test('duplicate requestId is rejected while the original command keeps running', async () => {
  const { adapter, registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport);

    const first = adapter.execute({
      requestId: 'dup-1',
      deviceId: DEVICE_ID,
      entityKey: 'screen_brightness',
      value: 40,
    });
    await tick(5);
    assert.deepEqual(transport.last(), {
      type: 'command',
      requestId: 'dup-1',
      entityKey: 'screen_brightness',
      value: 40,
    });
    const sentAfterFirst = transport.sent.length;

    const duplicate = await adapter.execute({
      requestId: 'dup-1',
      deviceId: DEVICE_ID,
      entityKey: 'screen_brightness',
      value: 90,
    });
    assert.deepEqual(duplicate, { ok: false, error: 'Duplicate requestId' });
    assert.equal(transport.sent.length, sentAfterFirst);

    transport.emit(JSON.stringify({ type: 'command_result', requestId: 'dup-1', ok: true }));
    assert.deepEqual(await first, { ok: true });
    await tick();
    const brightness = registry.getEntity(DEVICE_ID, 'screen_brightness');
    assert.equal(brightness?.get?.value, 40);
    assert.equal(brightness?.get?.display, '40 %');
  } finally {
    await manager.stopAll();
  }
});

test('repeated hello reuses the raw phone device id for string and numeric forms', async () => {
  const { adapter, registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport, { deviceId: '1009', name: 'First' });
    await sayHello(transport, { deviceId: 1009, name: 'Second' });
    await sayHello(transport, { deviceId: '1009', name: undefined, model: undefined });

    const devices = await adapter.listDevices();
    assert.equal(devices.length, 1);
    assert.equal(devices[0]!.deviceId, '1009');
    assert.equal(devices[0]!.name, 'Second');
    assert.equal(transport.last().deviceId, '1009');

    const ids = registry.snapshot().map(device => device.deviceId);
    assert.deepEqual(ids, ['1009']);
  } finally {
    await manager.stopAll();
  }
});

test('phone hello accepts numeric and maximum deviceIds', async () => {
  const { adapter, registry, manager, transport } = await createFixture();
  try {
    await sayHello(transport, { deviceId: 1002, name: 'Numeric phone' });

    assert.deepEqual(transport.last(), {
      type: 'hello_ack',
      deviceId: '1002',
      name: 'Numeric phone',
    });
    assert.equal(registry.getDevice('1002')?.name, 'Numeric phone');

    await sayHello(transport, { deviceId: 0xfffffffe, name: 'Max phone' });
    assert.deepEqual(transport.last(), {
      type: 'hello_ack',
      deviceId: '4294967294',
      name: 'Max phone',
    });
    assert.equal(registry.getDevice('4294967294')?.name, 'Max phone');
    assert.deepEqual((await adapter.listDevices()).map(device => device.deviceId), ['1002', '4294967294']);
  } finally {
    await manager.stopAll();
  }
});

test('phone hello rejects invalid deviceIds without registering a device', async () => {
  const { adapter, manager, transport } = await createFixture();
  try {
    const invalidIds: unknown[] = [0, '0', 0xffffffff, '4294967295', 'phone:1001', 'abc', 0x100000000, '4294967296', -1, 1.5, '', null];
    for (const deviceId of invalidIds) {
      transport.emit(JSON.stringify({ type: 'hello', deviceId, name: 'Invalid' }));
      await tick();
      assert.deepEqual(
        transport.last(),
        { type: 'error', error: 'deviceId must be an unsigned 32-bit integer' },
        `expected deviceId ${String(deviceId)} to be rejected`
      );
    }
    assert.deepEqual(await adapter.listDevices(), []);
  } finally {
    await manager.stopAll();
  }
});
