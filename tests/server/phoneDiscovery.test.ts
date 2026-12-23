import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { test } from 'node:test';

import { scanDevices } from '@server/modules/devices/api/vuespController.ts';
import {
  decodePhoneAnnouncement,
  decodeVuespAnnouncement,
} from '@server/modules/devices/domain/protocols/vuespDiscovery.ts';
import { PHONE_ANNOUNCE_PORT, PHONE_ANNOUNCE_TYPE } from '@root/shared/phone.ts';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const phonePacket = (payload: unknown): Buffer => {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return Buffer.concat([Buffer.from([PHONE_ANNOUNCE_TYPE]), Buffer.from(body, 'utf8')]);
};

test('decodes a valid phone announce packet', () => {
  const message = phonePacket({
    v: 1,
    deviceId: 'raw-phone-1',
    name: 'Pixel 8',
    model: 'Pixel 8 Pro',
  });

  assert.deepEqual(decodePhoneAnnouncement(message, '192.0.2.40'), {
    kind: 'phone',
    deviceId: 'phone:raw-phone-1',
    rawId: 'raw-phone-1',
    name: 'Pixel 8',
    ip: '192.0.2.40',
    source: 'announce',
  });
});

test('phone announce does not duplicate the phone: prefix and trims fields', () => {
  const prefixed = decodePhoneAnnouncement(
    phonePacket({ deviceId: 'phone:raw-2', name: '  Pixel 9  ' }),
    '192.0.2.41'
  );
  assert.ok(prefixed);
  assert.equal(prefixed.deviceId, 'phone:raw-2');
  assert.equal(prefixed.rawId, 'raw-2');
  assert.equal(prefixed.name, 'Pixel 9');

  const padded = decodePhoneAnnouncement(phonePacket({ deviceId: '  raw-3  ' }), '192.0.2.42');
  assert.ok(padded);
  assert.equal(padded.deviceId, 'phone:raw-3');
  assert.equal(padded.rawId, 'raw-3');
  assert.equal(padded.name, 'Android raw-3');
});

test('phone announce falls back to Android <raw> and caps the name length', () => {
  for (const payload of [
    { deviceId: 'raw-4' },
    { deviceId: 'raw-4', name: '   ' },
    { deviceId: 'raw-4', name: 123 },
  ]) {
    const decoded = decodePhoneAnnouncement(phonePacket(payload), '192.0.2.43');
    assert.ok(decoded);
    assert.equal(decoded.name, 'Android raw-4');
  }

  const longName = 'A'.repeat(80);
  const decoded = decodePhoneAnnouncement(phonePacket({ deviceId: 'raw-5', name: longName }), '192.0.2.44');
  assert.ok(decoded);
  assert.equal(decoded.name.length, 64);
  assert.equal(decoded.name, 'A'.repeat(64));
});

test('ignores malformed phone announce packets', () => {
  const valid = phonePacket({ deviceId: 'raw-1', name: 'Phone' });
  const cases: Array<[string, unknown, string]> = [
    ['string payload', 'not a buffer', '192.0.2.45'],
    ['null payload', null, '192.0.2.45'],
    ['empty buffer', Buffer.alloc(0), '192.0.2.45'],
    ['single type byte', Buffer.from([PHONE_ANNOUNCE_TYPE]), '192.0.2.45'],
    ['wrong type 0x01', Buffer.concat([Buffer.from([0x01]), valid.subarray(1)]), '192.0.2.45'],
    ['wrong type 0x03', Buffer.concat([Buffer.from([0x03]), valid.subarray(1)]), '192.0.2.45'],
    ['ESP binary frame', Buffer.from([0x01, 0x00, 0x00, 0x00, 0x01]), '192.0.2.45'],
    ['not JSON', phonePacket('not json'), '192.0.2.45'],
    ['JSON array', phonePacket([]), '192.0.2.45'],
    ['JSON null', phonePacket('null'), '192.0.2.45'],
    ['JSON string', phonePacket('"raw"'), '192.0.2.45'],
    ['missing deviceId', phonePacket({ name: 'No id' }), '192.0.2.45'],
    ['numeric deviceId', phonePacket({ deviceId: 42 }), '192.0.2.45'],
    ['empty deviceId', phonePacket({ deviceId: '' }), '192.0.2.45'],
    ['blank deviceId', phonePacket({ deviceId: '   ' }), '192.0.2.45'],
    ['prefix-only deviceId', phonePacket({ deviceId: 'phone:' }), '192.0.2.45'],
    ['too long deviceId', phonePacket({ deviceId: 'x'.repeat(129) }), '192.0.2.45'],
    ['prefixed too long deviceId', phonePacket({ deviceId: `phone:${'x'.repeat(128)}` }), '192.0.2.45'],
    ['invalid IP', valid, 'not-an-ip'],
    ['empty IP', valid, ''],
  ];

  for (const [label, payload, address] of cases) {
    assert.equal(
      decodePhoneAnnouncement(payload as Buffer, address),
      null,
      `${label} must be ignored`
    );
  }

  // Sanity: the valid packet decodes and the ESP decoder does not accept it.
  assert.ok(decodePhoneAnnouncement(valid, '192.0.2.45'));
  assert.equal(decodeVuespAnnouncement(valid, '192.0.2.45'), null);
});

test('scanDevices collects ESP and phone announces over UDP and ignores garbage', async () => {
  const espId = 0x00c49279;
  const espPacket = Buffer.alloc(5);
  espPacket[0] = 0x01;
  espPacket.writeUInt32BE(espId, 1);
  const phone = phonePacket({
    v: 1,
    deviceId: 'scan-phone-1',
    name: 'Scan Pixel',
    model: 'Pixel 8',
  });
  const garbage = Buffer.from('not an announce', 'utf8');

  const sender = dgram.createSocket('udp4');
  const scan = scanDevices({ duration: 700 });
  scan.catch(() => {});
  let timer: ReturnType<typeof setInterval> | undefined;

  try {
    await delay(150);
    timer = setInterval(() => {
      sender.send(espPacket, PHONE_ANNOUNCE_PORT, '127.0.0.1');
      sender.send(phone, PHONE_ANNOUNCE_PORT, '127.0.0.1');
      sender.send(garbage, PHONE_ANNOUNCE_PORT, '127.0.0.1');
    }, 80);

    const result = await scan;
    // Real LAN devices may announce on the same port; only inspect localhost traffic.
    const local = result.filter(item => item.ip === '127.0.0.1');
    assert.equal(local.length, 2, `unexpected local scan result: ${JSON.stringify(local)}`);

    const device = local.find(item => 'command' in item);
    assert.ok(device && 'command' in device);
    assert.deepEqual(device, {
      command: 98,
      firmware: [0, 0, 0],
      deviceId: espId,
      name: 'vuesp-00C49279',
      ip: '127.0.0.1',
      source: 'announce',
    });

    const discoveredPhone = local.find(item => 'kind' in item && item.kind === 'phone');
    assert.ok(discoveredPhone && 'kind' in discoveredPhone && discoveredPhone.kind === 'phone');
    assert.deepEqual(discoveredPhone, {
      kind: 'phone',
      deviceId: 'phone:scan-phone-1',
      rawId: 'scan-phone-1',
      name: 'Scan Pixel',
      ip: '127.0.0.1',
      source: 'announce',
    });
  } finally {
    if (timer) clearInterval(timer);
    await new Promise<void>(resolve => sender.close(() => resolve()));
  }
});
