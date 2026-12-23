import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decodeVuespAnnouncement } from '@server/modules/devices/domain/protocols/vuespDiscovery.ts';

const announce = (deviceId: number, kind = 1, port = 80): Buffer => {
  const message = Buffer.alloc(8);
  message[0] = 0x07;
  message.writeUInt32BE(deviceId, 1);
  message[5] = kind;
  message.writeUInt16BE(port, 6);
  return message;
};

test('decodes the 8-byte 0x07 announce frame for esp and android devices', () => {
  assert.deepEqual(decodeVuespAnnouncement(announce(0x00c49279, 1, 80), '192.0.2.30'), {
    command: 98,
    firmware: [0, 0, 0],
    deviceId: 0x00c49279,
    name: 'vuesp-00C49279',
    ip: '192.0.2.30',
    source: 'announce',
    kind: 'esp',
    port: 80,
  });

  assert.deepEqual(decodeVuespAnnouncement(announce(0x00c4927a, 2, 8080), '192.0.2.31'), {
    command: 98,
    firmware: [0, 0, 0],
    deviceId: 0x00c4927a,
    name: 'vuesp-00C4927A',
    ip: '192.0.2.31',
    source: 'announce',
    kind: 'android',
    port: 8080,
  });
});

test('decodes boundary ids and big-endian ports', () => {
  assert.deepEqual(decodeVuespAnnouncement(announce(1, 1, 1), '192.0.2.32'), {
    command: 98,
    firmware: [0, 0, 0],
    deviceId: 1,
    name: 'vuesp-00000001',
    ip: '192.0.2.32',
    source: 'announce',
    kind: 'esp',
    port: 1,
  });

  assert.deepEqual(decodeVuespAnnouncement(announce(0xfffffffe, 2, 65535), '192.0.2.33'), {
    command: 98,
    firmware: [0, 0, 0],
    deviceId: 0xfffffffe,
    name: 'vuesp-FFFFFFFE',
    ip: '192.0.2.33',
    source: 'announce',
    kind: 'android',
    port: 65535,
  });

  // Port is big-endian: 0x1F90 = 8080, not 0x901F.
  const packet = announce(42, 2, 8080);
  assert.deepEqual([...packet.subarray(6)], [0x1f, 0x90]);
});

test('ignores malformed, legacy 0x01 and invalid announce payloads', () => {
  const legacy = Buffer.alloc(5);
  legacy[0] = 0x01;
  legacy.writeUInt32BE(42, 1);

  const cases: Array<[string, unknown, string]> = [
    ['string payload', 'not a buffer', '192.0.2.40'],
    ['null payload', null, '192.0.2.40'],
    ['empty buffer', Buffer.alloc(0), '192.0.2.40'],
    ['legacy 5-byte 0x01', legacy, '192.0.2.40'],
    ['short packet', announce(42).subarray(0, 7), '192.0.2.40'],
    ['long packet', Buffer.concat([announce(42), Buffer.from([0])]), '192.0.2.40'],
    ['wrong type 0x01', (() => { const p = announce(42); p[0] = 0x01; return p; })(), '192.0.2.40'],
    ['wrong type 0x02', (() => { const p = announce(42); p[0] = 0x02; return p; })(), '192.0.2.40'],
    ['unknown kind 0', announce(42, 0), '192.0.2.40'],
    ['unknown kind 3', announce(42, 3), '192.0.2.40'],
    ['unknown kind 255', announce(42, 255), '192.0.2.40'],
    ['zero port', announce(42, 1, 0), '192.0.2.40'],
    ['zero deviceId', announce(0, 1, 80), '192.0.2.40'],
    ['max deviceId', announce(0xffffffff, 1, 80), '192.0.2.40'],
    ['invalid IP', announce(42, 1, 80), 'not-an-ip'],
    ['empty IP', announce(42, 1, 80), ''],
  ];

  for (const [label, payload, address] of cases) {
    assert.equal(
      decodeVuespAnnouncement(payload as Buffer, address),
      null,
      `${label} must be ignored`,
    );
  }
});
