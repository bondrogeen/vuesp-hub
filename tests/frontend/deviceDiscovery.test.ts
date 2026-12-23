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

test('filters scanned devices registered with the same kind, port and IP or ID', () => {
  const scanned = [
    discovered(1, '192.0.2.10', 'Registered IP'),
    discovered(2, '192.0.2.11', 'New'),
    discovered(3, '192.0.2.12', 'Registered ID'),
  ];
  const devices = [
    registered(1, '192.0.2.10'),
    registered(3, '192.0.2.99'),
  ];

  assert.deepEqual(mergeDiscoveredDevices(scanned, devices), [
    discovered(2, '192.0.2.11', 'New'),
  ]);
});

test('keeps devices that differ by kind or port on the same IP or ID', () => {
  const scanned = [
    discovered(1, '192.0.2.20', 'ESP', { kind: 'esp', port: 80 }),
    discovered(1, '192.0.2.20', 'Android', { kind: 'android', port: 8080 }),
    discovered(1, '192.0.2.21', 'ESP custom port', { kind: 'esp', port: 8081 }),
  ];
  const devices = [registered(1, '192.0.2.20', 'esp', 80)];

  assert.deepEqual(mergeDiscoveredDevices(scanned, devices), [
    discovered(1, '192.0.2.20', 'Android', { kind: 'android', port: 8080 }),
    discovered(1, '192.0.2.21', 'ESP custom port', { kind: 'esp', port: 8081 }),
  ]);
});

test('registered phone records do not filter discovered devices', () => {
  const scanned = [
    discovered(1001, '192.0.2.30', 'Same phone ID', { kind: 'android', port: 8080 }),
    discovered(1002, '192.0.2.31', 'New', { kind: 'android', port: 8080 }),
  ];
  const devices = [registered(1001, '192.0.2.30', 'phone', 8080)];

  assert.deepEqual(mergeDiscoveredDevices(scanned, devices), scanned);
});

test('suppresses duplicate scanned devices by kind, port and ID or IP', () => {
  const scanned = [
    discovered(10, '192.0.2.40', 'First'),
    discovered(10, '192.0.2.41', 'Duplicate ID'),
    discovered(11, '192.0.2.40', 'Duplicate IP'),
    discovered(10, '192.0.2.40', 'Same IP other port', { kind: 'android', port: 8080 }),
  ];

  assert.deepEqual(mergeDiscoveredDevices(scanned, []), [
    discovered(10, '192.0.2.40', 'First'),
    discovered(10, '192.0.2.40', 'Same IP other port', { kind: 'android', port: 8080 }),
  ]);
});

test('does not merge phone adapter object devices into discovery results', () => {
  assert.deepEqual(mergeDiscoveredDevices([], []), []);
});
