import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decodeVuespAnnouncement } from '@server/modules/devices/domain/protocols/vuespDiscovery.ts';

const announce = (deviceId: number): Buffer => {
  const message = Buffer.alloc(5);
  message[0] = 0x01;
  message.writeUInt32BE(deviceId, 1);
  return message;
};

test('decodes the 5-byte Vuesp announce frame', () => {
  assert.deepEqual(decodeVuespAnnouncement(announce(0x00c49279), '192.0.2.30'), {
    command: 98,
    firmware: [0, 0, 0],
    deviceId: 0x00c49279,
    name: 'vuesp-00C49279',
    ip: '192.0.2.30',
    source: 'announce',
  });
});

test('ignores malformed and non-announce payloads', () => {
  assert.equal(decodeVuespAnnouncement(Buffer.alloc(2), '192.0.2.31'), null);
  assert.equal(decodeVuespAnnouncement(announce(1), 'not-an-ip'), null);
  assert.equal(decodeVuespAnnouncement(announce(0), '192.0.2.31'), null);
  assert.equal(decodeVuespAnnouncement(announce(0xffffffff), '192.0.2.31'), null);
  const wrongType = announce(1);
  wrongType[0] = 0x02;
  assert.equal(decodeVuespAnnouncement(wrongType, '192.0.2.31'), null);
});
