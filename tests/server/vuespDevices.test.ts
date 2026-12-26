import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Device, VuespDevices } from '@server/modules/devices/application/vuespDevices.ts';
import type { IDeviceConnectionRecord } from '@root/shared/device.ts';

const record = (id: number, overrides: Partial<IDeviceConnectionRecord> = {}): IDeviceConnectionRecord => ({
  id,
  uuid: `uuid-${id}`,
  protocol: 'vuesp',
  kind: 'esp',
  port: 80,
  deviceId: 500 + id,
  name: `Device ${id}`,
  ip: '',
  firmware: [],
  addedAt: '2026-01-01T00:00:00.000Z',
  username: '',
  password: '',
  ...overrides,
});

test('connection does not block on endpoint resolution', async () => {
  let release!: (value: { ip: string; port: number } | null) => void;
  let resolvedKind = '';
  let resolvedId = 0;
  const manager = new VuespDevices([record(1)], {
    resolveEndpoint: (kind, deviceId) => {
      resolvedKind = kind;
      resolvedId = deviceId;
      return new Promise(resolve => {
        release = resolve;
      });
    },
  });

  const started = Date.now();
  await manager.connection();
  assert.ok(Date.now() - started < 100);
  assert.equal(resolvedKind, 'esp');
  assert.equal(resolvedId, 501);

  const updates: Array<{ recordId: number; ip: string; port: number }> = [];
  const tracking = new VuespDevices([record(2)], {
    resolveEndpoint: async () => ({ ip: '127.0.0.1', port: 1 }),
    onEndpointResolved: (recordId, endpoint) => updates.push({ recordId, ...endpoint }),
  });
  tracking.on('error', () => {});
  try {
    const result = tracking.connection();
    assert.equal(result instanceof Promise, true);
    await result;
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(updates, [{ recordId: 2, ip: '127.0.0.1', port: 1 }]);
  } finally {
    tracking.disconnection();
    manager.disconnection();
    release(null);
  }
});

test('forwards voice text and binary sends by uuid, ip or name', () => {
  const textCalls: Array<{ uuid: string; text: string }> = [];
  const binaryCalls: Array<{ uuid: string; data: Buffer }> = [];
  const originalSendText = Device.prototype.sendText;
  const originalSendBinary = Device.prototype.sendBinary;
  Device.prototype.sendText = function sendText(text: string) {
    textCalls.push({ uuid: this.uuid, text });
    return true;
  };
  Device.prototype.sendBinary = function sendBinary(data: Buffer | Uint8Array) {
    binaryCalls.push({ uuid: this.uuid, data: Buffer.from(data) });
    return true;
  };
  const manager = new VuespDevices([
    record(1, { ip: '192.0.2.1' }),
    record(2, { ip: '192.0.2.2', name: 'Hall' }),
  ]);
  try {
    assert.equal(manager.onSendText('uuid-1', '{"type":"voice_open"}'), true);
    assert.equal(manager.onSendText('192.0.2.2', 'activate'), true);
    assert.equal(manager.onSendText('Hall', 'cancel'), true);
    assert.equal(manager.onSendText('missing', 'x'), false);
    assert.deepEqual(textCalls, [
      { uuid: 'uuid-1', text: '{"type":"voice_open"}' },
      { uuid: 'uuid-2', text: 'activate' },
      { uuid: 'uuid-2', text: 'cancel' },
    ]);

    const audio = Buffer.from([0xff, 0x01, 9]);
    assert.equal(manager.onSendBinary('uuid-1', audio), true);
    assert.equal(manager.onSendBinary('192.0.2.2', audio), true);
    assert.equal(manager.onSendBinary('Hall', audio), true);
    assert.equal(manager.onSendBinary('', audio), false);
    assert.deepEqual(binaryCalls, [
      { uuid: 'uuid-1', data: audio },
      { uuid: 'uuid-2', data: audio },
      { uuid: 'uuid-2', data: audio },
    ]);
  } finally {
    Device.prototype.sendText = originalSendText;
    Device.prototype.sendBinary = originalSendBinary;
    manager.disconnection();
  }
});
