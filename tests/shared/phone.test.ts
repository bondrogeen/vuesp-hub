import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  isPhoneSocketPath,
  parsePhoneDeviceId,
  PHONE_DEVICE_ID_MAX,
  PHONE_WS_PATH,
} from '@root/shared/phone.ts';

test('parses valid unsigned 32-bit phone device IDs into decimal strings', () => {
  assert.equal(PHONE_DEVICE_ID_MAX, 0xfffffffe);
  assert.equal(parsePhoneDeviceId(1), '1');
  assert.equal(parsePhoneDeviceId(1001), '1001');
  assert.equal(parsePhoneDeviceId(0xfffffffe), '4294967294');
  assert.equal(parsePhoneDeviceId('1'), '1');
  assert.equal(parsePhoneDeviceId('1001'), '1001');
  assert.equal(parsePhoneDeviceId(' 1001 '), '1001');
  assert.equal(parsePhoneDeviceId('4294967294'), '4294967294');
});

test('rejects phone device IDs outside the unsigned 32-bit range or non-decimal forms', () => {
  const invalid: unknown[] = [
    0,
    '0',
    -1,
    '-1',
    1.5,
    0xffffffff,
    '4294967295',
    0x100000000,
    '4294967296',
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '',
    '   ',
    'abc',
    '123abc',
    'phone:123',
    '0x10',
    null,
    undefined,
    true,
    {},
    [],
  ];
  for (const value of invalid) {
    assert.equal(parsePhoneDeviceId(value), null, `expected ${String(value)} to be rejected`);
  }
});

test('matches the phone WebSocket path', () => {
  assert.equal(PHONE_WS_PATH, '/ws/phone');
  assert.equal(isPhoneSocketPath('/ws/phone'), true);
  assert.equal(isPhoneSocketPath('/ws/phone/'), true);
  assert.equal(isPhoneSocketPath('/ws/phonex'), false);
  assert.equal(isPhoneSocketPath('/ws/other'), false);
});
