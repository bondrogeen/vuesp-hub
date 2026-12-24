import assert from 'node:assert/strict';
import { test } from 'node:test';

import { VuespDevices } from '@server/modules/devices/application/vuespDevices.ts';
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
