import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mergeDiscoveredDevices, type IDiscoveredRegistryDevice } from '@/utils/deviceDiscovery.ts';
import type { IDiscoveredDevice, TDeviceKind } from '@/types';

const discovered = (
  deviceId: number,
  ip: string,
  name = `Device ${deviceId}`,
  overrides: Partial<IDiscoveredDevice> = {},
): IDiscoveredDevice => ({
  command: 98,
  firmware: [0, 0, 0],
  deviceId,
  name,
  ip,
  source: 'announce',
  kind: 'esp',
  port: 80,
  ...overrides,
});

const registered = (
  deviceId: number | string,
  ip: string,
  kind: TDeviceKind = 'esp',
  port = kind === 'esp' ? 80 : 8080,
): IDiscoveredRegistryDevice => ({
  protocol: kind === 'phone' ? 'phone' : 'vuesp',
  kind,
  port,
  deviceId,
  ip,
});

test('filters scanned devices registered with the same kind and deviceId even when IP and port changed', () => {
  const scanned = [
    discovered(1, '192.0.2.10', 'Registered moved'),
    discovered(2, '192.0.2.11', 'New'),
    discovered(3, '192.0.2.12', 'Registered other port'),
  ];
  const devices = [
    registered(1, '192.0.2.99', 'esp', 8080),
    registered(3, '192.0.2.12', 'esp', 8080),
  ];

  assert.deepEqual(mergeDiscoveredDevices(scanned, devices), [
    discovered(2, '192.0.2.11', 'New'),
  ]);
});

test('keeps devices that differ by kind on the same deviceId or IP', () => {
  const scanned = [
    discovered(1, '192.0.2.20', 'ESP'),
    discovered(1, '192.0.2.20', 'Android', { kind: 'android', port: 8080 }),
    discovered(1, '192.0.2.21', 'Phone', { kind: 'phone', port: 8080 }),
  ];
  const devices = [registered(1, '192.0.2.20')];

  assert.deepEqual(mergeDiscoveredDevices(scanned, devices), [
    discovered(1, '192.0.2.20', 'Android', { kind: 'android', port: 8080 }),
    discovered(1, '192.0.2.21', 'Phone', { kind: 'phone', port: 8080 }),
  ]);
});

test('registered phone records do not filter discovered vuesp devices', () => {
  const scanned = [
    discovered(1001, '192.0.2.30', 'Same phone ID', { kind: 'android', port: 8080 }),
    discovered(1001, '192.0.2.31', 'Same phone ID ESP'),
    discovered(1002, '192.0.2.32', 'New', { kind: 'android', port: 8080 }),
  ];
  const devices = [registered(1001, '192.0.2.30', 'phone', 8080)];

  assert.deepEqual(mergeDiscoveredDevices(scanned, devices), scanned);
});

test('deduplicates scanned devices by kind and deviceId keeping the last announcement', () => {
  const scanned = [
    discovered(10, '192.0.2.40', 'First'),
    discovered(10, '192.0.2.41', 'Updated address', { port: 8081 }),
    discovered(11, '192.0.2.42', 'Other'),
    discovered(10, '192.0.2.40', 'Other kind', { kind: 'android', port: 8080 }),
  ];

  assert.deepEqual(mergeDiscoveredDevices(scanned, []), [
    discovered(10, '192.0.2.41', 'Updated address', { port: 8081 }),
    discovered(11, '192.0.2.42', 'Other'),
    discovered(10, '192.0.2.40', 'Other kind', { kind: 'android', port: 8080 }),
  ]);
});

test('does not match registered records without a deviceId by IP or port', () => {
  const scanned = [discovered(1, '192.0.2.50')];
  const devices: IDiscoveredRegistryDevice[] = [{ ip: '192.0.2.50', kind: 'esp', port: 80 }];

  assert.deepEqual(mergeDiscoveredDevices(scanned, devices), scanned);
});

test('does not merge phone adapter object devices into discovery results', () => {
  assert.deepEqual(mergeDiscoveredDevices([], []), []);
});
