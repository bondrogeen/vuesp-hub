import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getDeviceWebUrl } from '@/utils/deviceUrl.ts';

test('builds web URLs from the device port', () => {
  assert.equal(getDeviceWebUrl('192.168.1.10'), 'http://192.168.1.10/');
  assert.equal(getDeviceWebUrl('192.168.1.10', 80), 'http://192.168.1.10/');
  assert.equal(getDeviceWebUrl('192.168.1.10', 8080), 'http://192.168.1.10:8080/');
  assert.equal(getDeviceWebUrl('192.168.1.10', 8081), 'http://192.168.1.10:8081/');
});

test('wraps IPv6 hosts in brackets and applies the port', () => {
  assert.equal(getDeviceWebUrl('fe80::1'), 'http://[fe80::1]/');
  assert.equal(getDeviceWebUrl('fe80::1', 80), 'http://[fe80::1]/');
  assert.equal(getDeviceWebUrl('fe80::1', 8080), 'http://[fe80::1]:8080/');
  assert.equal(getDeviceWebUrl('[fe80::1]', 8080), 'http://[fe80::1]:8080/');
});

test('returns an empty URL for an empty or whitespace IP', () => {
  assert.equal(getDeviceWebUrl(''), '');
  assert.equal(getDeviceWebUrl('   '), '');
  assert.equal(getDeviceWebUrl('', 8080), '');
  assert.equal(getDeviceWebUrl('\t fe80::1 \n', 8080), 'http://[fe80::1]:8080/');
});
