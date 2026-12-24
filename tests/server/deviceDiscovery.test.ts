import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { test } from 'node:test';

import { DeviceDiscovery } from '@server/modules/devices/application/deviceDiscovery.ts';
import type { IDiscoveredDevice } from '@root/shared/device.ts';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

const announce = (deviceId: number, kind: number, port: number): Buffer => {
  const packet = Buffer.alloc(8);
  packet[0] = 0x07;
  packet.writeUInt32BE(deviceId, 1);
  packet[5] = kind;
  packet.writeUInt16BE(port, 6);
  return packet;
};

const bindSender = async (address = '127.0.0.1'): Promise<dgram.Socket> => {
  const socket = dgram.createSocket('udp4');
  await new Promise<void>((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, address, () => resolve());
  });
  return socket;
};

const send = (socket: dgram.Socket, packet: Buffer, port: number, address = '127.0.0.1') =>
  new Promise<void>((resolve, reject) => {
    socket.send(packet, port, address, error => error ? reject(error) : resolve());
  });

const closeSocket = (socket: dgram.Socket) =>
  new Promise<void>(resolve => socket.close(() => resolve()));

const waitFor = async (condition: () => boolean, timeout = 2000): Promise<void> => {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeout) throw new Error('Timed out waiting for condition');
    await delay(5);
  }
};

test('resolves an endpoint from an announce and updates it on a newer announce', async () => {
  const updates: IDiscoveredDevice[] = [];
  const discovery = new DeviceDiscovery({ port: 0, cacheTtlMs: 5000, onUpdate: device => updates.push(device) });
  await discovery.start();
  const targetPort = discovery.port;
  assert.ok(targetPort > 0);
  const sender = await bindSender('127.0.0.1');
  const secondSender = await bindSender('127.0.0.2');
  try {
    const pending = discovery.resolve('esp', 100, 1000);
    await send(sender, announce(100, 1, 80), targetPort);
    assert.deepEqual(await pending, { ip: '127.0.0.1', port: 80 });

    // A fresh cache entry resolves immediately.
    assert.deepEqual(await discovery.resolve('esp', 100, 1000), { ip: '127.0.0.1', port: 80 });

    await send(sender, announce(100, 1, 8081), targetPort);
    await waitFor(() => updates.length >= 2);
    assert.deepEqual(await discovery.resolve('esp', 100, 1000), { ip: '127.0.0.1', port: 8081 });

    await send(secondSender, announce(100, 1, 9090), targetPort);
    await waitFor(() => updates.length >= 3);
    assert.deepEqual(await discovery.resolve('esp', 100, 1000), { ip: '127.0.0.2', port: 9090 });
  } finally {
    await discovery.stop();
    await closeSocket(sender);
    await closeSocket(secondSender);
  }
});

test('returns null on resolve timeout and when the cached announce is stale', async () => {
  const updates: IDiscoveredDevice[] = [];
  const discovery = new DeviceDiscovery({ port: 0, cacheTtlMs: 50, onUpdate: device => updates.push(device) });
  await discovery.start();
  const targetPort = discovery.port;
  const sender = await bindSender();
  try {
    assert.equal(await discovery.resolve('esp', 200, 40), null);

    await send(sender, announce(200, 1, 80), targetPort);
    await waitFor(() => updates.length === 1);
    assert.deepEqual(await discovery.resolve('esp', 200, 1000), { ip: '127.0.0.1', port: 80 });

    await delay(70);
    assert.equal(await discovery.resolve('esp', 200, 40), null);

    const waiting = discovery.resolve('android', 201, 5000);
    await discovery.stop();
    assert.equal(await waiting, null);
  } finally {
    await closeSocket(sender);
  }
});

test('scan collects announces received during the scan window', async () => {
  const discovery = new DeviceDiscovery({ port: 0 });
  await discovery.start();
  const targetPort = discovery.port;
  const sender = await bindSender();
  try {
    const scanning = discovery.scan(300);
    await delay(30);
    await send(sender, announce(301, 1, 80), targetPort);
    await send(sender, announce(302, 2, 8080), targetPort);
    await send(sender, Buffer.from('not an announce'), targetPort);

    const devices = await scanning;
    const byId = new Map(devices.map(device => [device.deviceId, device]));
    assert.equal(devices.length, 2);
    assert.equal(byId.get(301)?.ip, '127.0.0.1');
    assert.equal(byId.get(301)?.kind, 'esp');
    assert.equal(byId.get(301)?.port, 80);
    assert.equal(byId.get(302)?.kind, 'android');
    assert.equal(byId.get(302)?.port, 8080);
  } finally {
    await discovery.stop();
    await closeSocket(sender);
  }
});
