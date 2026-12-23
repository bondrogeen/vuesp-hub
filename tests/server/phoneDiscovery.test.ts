import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { test } from 'node:test';

import { scanDevices } from '@server/modules/devices/api/vuespController.ts';
import { decodeVuespAnnouncement } from '@server/modules/devices/domain/protocols/vuespDiscovery.ts';
import { DEVICE_DISCOVERY_PORT } from '@root/shared/device.ts';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const announce = (deviceId: number, kind: number, port: number): Buffer => {
  const packet = Buffer.alloc(8);
  packet[0] = 0x07;
  packet.writeUInt32BE(deviceId, 1);
  packet[5] = kind;
  packet.writeUInt16BE(port, 6);
  return packet;
};

const legacyVuespPacket = (deviceId: number): Buffer => {
  const packet = Buffer.alloc(5);
  packet[0] = 0x01;
  packet.writeUInt32BE(deviceId, 1);
  return packet;
};

const legacyPhonePacket = (payload: unknown): Buffer => {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return Buffer.concat([Buffer.from([0x02]), Buffer.from(body, 'utf8')]);
};

test('scanDevices collects esp and android announces and ignores informer/legacy packets', async () => {
  const espId = 0x00c49279;
  const androidId = 0x00c4927a;
  const espPacket = announce(espId, 1, 80);
  const androidPacket = announce(androidId, 2, 8080);
  const oldVuesp = legacyVuespPacket(123);
  const legacyPhone = legacyPhonePacket({
    v: 1,
    deviceId: 1001,
    name: 'Legacy Pixel',
  });
  const garbage = Buffer.from('not an announce', 'utf8');
  const zeroPort = announce(456, 2, 0);

  const sender = dgram.createSocket('udp4');
  const scan = scanDevices({ duration: 700 });
  scan.catch(() => {});
  let timer: ReturnType<typeof setInterval> | undefined;

  try {
    await delay(150);
    timer = setInterval(() => {
      sender.send(espPacket, DEVICE_DISCOVERY_PORT, '127.0.0.1');
      sender.send(androidPacket, DEVICE_DISCOVERY_PORT, '127.0.0.1');
      sender.send(oldVuesp, DEVICE_DISCOVERY_PORT, '127.0.0.1');
      sender.send(legacyPhone, DEVICE_DISCOVERY_PORT, '127.0.0.1');
      sender.send(garbage, DEVICE_DISCOVERY_PORT, '127.0.0.1');
      sender.send(zeroPort, DEVICE_DISCOVERY_PORT, '127.0.0.1');
    }, 80);

    const result = await scan;
    // Real LAN devices may announce on the same port; only inspect localhost traffic.
    const local = result.filter(item => item.ip === '127.0.0.1');
    assert.equal(local.length, 2, `unexpected local scan result: ${JSON.stringify(local)}`);
    const byId = new Map(local.map(item => [item.deviceId, item]));
    assert.deepEqual(byId.get(espId), {
      command: 98,
      firmware: [0, 0, 0],
      deviceId: espId,
      name: 'vuesp-00C49279',
      ip: '127.0.0.1',
      source: 'announce',
      kind: 'esp',
      port: 80,
    });
    assert.deepEqual(byId.get(androidId), {
      command: 98,
      firmware: [0, 0, 0],
      deviceId: androidId,
      name: 'vuesp-00C4927A',
      ip: '127.0.0.1',
      source: 'announce',
      kind: 'android',
      port: 8080,
    });
  } finally {
    if (timer) clearInterval(timer);
    await new Promise<void>(resolve => sender.close(() => resolve()));
  }
});

test('informer legacy announce is not discovered', () => {
  assert.equal(decodeVuespAnnouncement(legacyPhonePacket({ deviceId: 1001, name: 'Informer' }), '192.0.2.40'), null);
  assert.equal(decodeVuespAnnouncement(legacyVuespPacket(1001), '192.0.2.40'), null);
});
