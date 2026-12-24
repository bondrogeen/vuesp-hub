import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isDeviceEventPayload,
  isDiscoveredDevice,
  parseBroadcastDeviceCommand,
  parseDeviceCreateInput,
  parseDeviceUpdateInput,
  parseTargetedDeviceCommand,
} from '@root/shared/device.ts';

test('parses valid registry inputs and preserves legacy numeric device IDs', () => {
  assert.deepEqual(
    parseDeviceCreateInput({
      deviceId: '4294967295',
      firmware: [1, 2, 3],
      ip: '192.0.2.40',
      name: 'Desk lamp',
      password: null,
    }),
    {
      protocol: 'vuesp',
      kind: 'esp',
      port: 80,
      deviceId: 0xffffffff,
      firmware: [1, 2, 3],
      ip: '192.0.2.40',
      name: 'Desk lamp',
      password: '',
    }
  );
});

test('parses phone create inputs with raw unsigned 32-bit device IDs only', () => {
  assert.deepEqual(
    parseDeviceCreateInput({
      protocol: 'phone',
      deviceId: ' 1001 ',
      ip: '192.0.2.43',
      name: 'Phone',
      username: 'ignored',
      password: 'ignored',
      firmware: [1, 2, 3],
    }),
    {
      protocol: 'phone',
      kind: 'phone',
      port: 8080,
      deviceId: '1001',
      firmware: [],
      ip: '192.0.2.43',
      name: 'Phone',
    }
  );

  assert.deepEqual(
    parseDeviceCreateInput({
      protocol: 'phone',
      deviceId: 1002,
      ip: '192.0.2.44',
      name: 'Numeric phone',
    }),
    {
      protocol: 'phone',
      kind: 'phone',
      port: 8080,
      deviceId: '1002',
      firmware: [],
      ip: '192.0.2.44',
      name: 'Numeric phone',
    }
  );

  assert.equal(
    parseDeviceCreateInput({ protocol: 'phone', deviceId: 1, ip: '192.0.2.45', name: 'Min' }).deviceId,
    '1'
  );
  assert.equal(
    parseDeviceCreateInput({ protocol: 'phone', deviceId: 0xfffffffe, ip: '192.0.2.46', name: 'Max' }).deviceId,
    '4294967294'
  );
  assert.equal(
    parseDeviceCreateInput({ protocol: 'phone', deviceId: '4294967294', ip: '192.0.2.48', name: 'Max string' }).deviceId,
    '4294967294'
  );

  assert.deepEqual(
    parseDeviceCreateInput({
      protocol: 'vuesp',
      deviceId: '42',
      ip: '192.0.2.49',
      name: 'Device',
    }),
    {
      protocol: 'vuesp',
      kind: 'esp',
      port: 80,
      deviceId: 42,
      firmware: [],
      ip: '192.0.2.49',
      name: 'Device',
    }
  );

  assert.throws(
    () => parseDeviceCreateInput({ protocol: 'unknown', deviceId: 1, ip: '192.0.2.50', name: 'Bad' }),
    /Device protocol must be vuesp or phone/
  );

  assert.equal(
    parseDeviceCreateInput({
      protocol: 'phone',
      kind: 'phone',
      deviceId: 1003,
      ip: '192.0.2.52',
      name: 'Phone with kind',
    }).kind,
    'phone',
  );
  for (const kind of ['esp', 'android']) {
    assert.throws(
      () => parseDeviceCreateInput({ protocol: 'phone', kind, deviceId: 1004, ip: '192.0.2.53', name: 'Bad phone kind' }),
      /Phone device kind must be phone/,
      `expected phone kind ${kind} to be rejected`,
    );
  }
  assert.throws(
    () => parseDeviceCreateInput({ protocol: 'vuesp', kind: 'phone', deviceId: 42, ip: '192.0.2.54', name: 'Bad vuesp kind' }),
    /Device kind must be esp or android/,
  );

  const invalidPhoneIds: unknown[] = [
    0,
    '0',
    -1,
    '-1',
    1.5,
    0xffffffff,
    '4294967295',
    0x100000000,
    '4294967296',
    '0x10',
    'phone:1001',
    '',
    '   ',
    'abc',
    null,
    undefined,
  ];
  for (const deviceId of invalidPhoneIds) {
    assert.throws(
      () => parseDeviceCreateInput({ protocol: 'phone', deviceId, ip: '192.0.2.51', name: 'Bad' }),
      /Phone device ID must be an unsigned 32-bit integer/,
      `expected phone deviceId ${String(deviceId)} to be rejected`
    );
  }
});

test('parses vuesp create inputs without ip and uses kind default ports', () => {
  assert.deepEqual(
    parseDeviceCreateInput({ deviceId: 42, name: 'Esp without address' }),
    {
      protocol: 'vuesp',
      kind: 'esp',
      port: 80,
      deviceId: 42,
      firmware: [],
      ip: '',
      name: 'Esp without address',
    },
  );
  assert.deepEqual(
    parseDeviceCreateInput({ deviceId: 43, kind: 'android', ip: '', name: 'Android without address' }),
    {
      protocol: 'vuesp',
      kind: 'android',
      port: 8080,
      deviceId: 43,
      firmware: [],
      ip: '',
      name: 'Android without address',
    },
  );
  assert.throws(
    () => parseDeviceCreateInput({ protocol: 'phone', deviceId: 1001, name: 'Phone without address' }),
    /A valid IPv4 or IPv6 address is required/,
  );
});

test('parses device kind and port with defaults and boundaries', () => {
  assert.deepEqual(
    parseDeviceCreateInput({
      deviceId: 7,
      kind: 'android',
      ip: '192.0.2.52',
      name: 'Android device',
    }),
    {
      protocol: 'vuesp',
      kind: 'android',
      port: 8080,
      deviceId: 7,
      firmware: [],
      ip: '192.0.2.52',
      name: 'Android device',
    },
  );
  assert.equal(
    parseDeviceCreateInput({ deviceId: 7, kind: 'android', port: '8081', ip: '192.0.2.53', name: 'Custom' }).port,
    8081,
  );
  assert.equal(
    parseDeviceCreateInput({ deviceId: 7, port: 65535, ip: '192.0.2.54', name: 'Max port' }).port,
    65535,
  );
  assert.equal(
    parseDeviceCreateInput({ deviceId: 7, port: 1, ip: '192.0.2.55', name: 'Min port' }).port,
    1,
  );

  for (const port of [0, -1, 65536, 1.5, '0', '65536', 'abc', '']) {
    assert.throws(
      () => parseDeviceCreateInput({ deviceId: 7, port, ip: '192.0.2.56', name: 'Bad port' }),
      /Port must be an integer between 1 and 65535/,
      `expected port ${String(port)} to be rejected`,
    );
  }
  assert.throws(
    () => parseDeviceCreateInput({ deviceId: 7, kind: 'other', ip: '192.0.2.57', name: 'Bad kind' }),
    /Device kind must be esp, android or phone/,
  );
  assert.deepEqual(parseDeviceUpdateInput({ kind: 'android', port: '8080' }), { kind: 'android', port: 8080 });
  assert.deepEqual(parseDeviceUpdateInput({ kind: 'esp' }), { kind: 'esp' });
  assert.throws(() => parseDeviceUpdateInput({ kind: 'phone' }), /Device kind must be esp or android/);
  assert.throws(() => parseDeviceUpdateInput({ port: 0 }), /Port must be an integer between 1 and 65535/);
  assert.throws(() => parseDeviceUpdateInput({ kind: 'unknown' }), /Device kind must be esp, android or phone/);
});

test('rejects malformed registry records and invalid partial updates', () => {
  assert.throws(() => parseDeviceCreateInput(null), /Device data must be an object/);
  assert.throws(
    () =>
      parseDeviceCreateInput({
        deviceId: -1,
        ip: '192.0.2.41',
        name: 'Invalid',
      }),
    /unsigned 32-bit integer/
  );
  assert.throws(
    () =>
      parseDeviceCreateInput({
        deviceId: 1.5,
        ip: '192.0.2.41',
        name: 'Invalid',
      }),
    /unsigned 32-bit integer/
  );
  assert.throws(
    () =>
      parseDeviceCreateInput({
        deviceId: 92,
        firmware: [1, 256],
        ip: '192.0.2.41',
        name: 'Invalid',
      }),
    /Firmware version/
  );
  assert.throws(() => parseDeviceUpdateInput({ password: 42 }), /password must be a string/);
  assert.deepEqual(parseDeviceUpdateInput({ password: null }), { password: '' });
});

test('validates targeted and broadcast commands before runtime dispatch', () => {
  assert.deepEqual(
    parseTargetedDeviceCommand({
      ip: '192.0.2.42',
      comm: 'PORT',
      data: { command: 2 },
    }),
    {
      ip: '192.0.2.42',
      comm: 'PORT',
      data: { command: 2 },
    }
  );
  assert.deepEqual(parseBroadcastDeviceCommand({ comm: 'INFO' }), { comm: 'INFO' });
  assert.throws(() => parseTargetedDeviceCommand({ comm: 'INFO' }), /device and command/);
  assert.throws(() => parseBroadcastDeviceCommand({ comm: '', data: {} }), /command name/);
  assert.throws(() => parseBroadcastDeviceCommand({ comm: 'INFO', data: [] }), /payload must be an object/);
  assert.throws(() => parseBroadcastDeviceCommand(null), /Command data must be an object/);
});

test('accepts only well-formed device events from the local socket boundary', () => {
  assert.equal(isDeviceEventPayload({ event: 'message', id: 7, key: 'INFO', data: {} }), true);
  assert.equal(isDeviceEventPayload({ event: '', id: 7 }), false);
  assert.equal(isDeviceEventPayload({ event: 'message', id: Number.NaN }), false);
  assert.equal(isDeviceEventPayload({ event: 'message', id: '__proto__', key: 'INFO' }), false);
  assert.equal(isDeviceEventPayload({ event: 'message', id: 7, key: '__proto__' }), false);
  assert.equal(isDeviceEventPayload(null), false);
});

test('accepts discovered devices with required kind and port', () => {
  const base = {
    command: 98,
    firmware: [0, 0, 0],
    deviceId: 1001,
    name: 'Device',
    ip: '192.0.2.60',
    source: 'announce',
    kind: 'esp',
    port: 80,
  };

  assert.equal(isDiscoveredDevice(base), true);
  assert.equal(isDiscoveredDevice({ ...base, kind: 'android', port: 8080 }), true);
  assert.equal(isDiscoveredDevice({ ...base, kind: 'phone' }), false);
  assert.equal(isDiscoveredDevice({ ...base, kind: 'unknown' }), false);
  assert.equal(isDiscoveredDevice({ ...base, kind: undefined }), false);
  assert.equal(isDiscoveredDevice({ ...base, port: 0 }), false);
  assert.equal(isDiscoveredDevice({ ...base, port: 65536 }), false);
  assert.equal(isDiscoveredDevice({ ...base, port: undefined }), false);
  assert.equal(isDiscoveredDevice({ ...base, firmware: [0, 0] }), false);
  assert.equal(isDiscoveredDevice({ ...base, deviceId: 0x100000000 }), false);
});
