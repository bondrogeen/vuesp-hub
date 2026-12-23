import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { test } from 'node:test';
import { WebSocket, WebSocketServer, type ClientOptions, type RawData } from 'ws';

import { PhoneAdapter } from '@server/modules/adapters/application/phoneAdapter.ts';
import {
  attachPhoneSocket,
  type IPhoneSocketHandle,
} from '@server/modules/adapters/sockets/phoneSocket.ts';

interface IJsonMessage {
  type?: string;
  [key: string]: unknown;
}

interface ITestServer {
  url: string;
  adapter: PhoneAdapter;
  server: Server;
  handle: IPhoneSocketHandle;
  cleanup: () => Promise<void>;
}

const delay = (ms = 10) => new Promise<void>(resolve => setTimeout(resolve, ms));

const openClient = (target: string, options?: ClientOptions): Promise<WebSocket> =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(target, options);
    const onError = (error: Error) => reject(error);
    ws.once('open', () => {
      ws.off('error', onError);
      resolve(ws);
    });
    ws.once('unexpected-response', (_request, response) => {
      const status = response.statusCode ?? 0;
      response.resume();
      ws.terminate();
      reject(new Error(`HTTP ${status}`));
    });
    ws.once('error', onError);
  });

const waitForClose = (ws: WebSocket): Promise<void> =>
  new Promise<void>(resolve => {
    if (ws.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    ws.once('close', () => resolve());
  });

const createCollector = (ws: WebSocket) => {
  const queue: IJsonMessage[] = [];
  const waiters: Array<(message: IJsonMessage) => void> = [];
  ws.on('message', (data: RawData) => {
    const message = JSON.parse(data.toString()) as IJsonMessage;
    const waiter = waiters.shift();
    if (waiter) waiter(message);
    else queue.push(message);
  });
  const next = (timeoutMs = 2_000): Promise<IJsonMessage> => {
    const queued = queue.shift();
    if (queued) return Promise.resolve(queued);
    return new Promise<IJsonMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for socket message')), timeoutMs);
      waiters.push(message => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  };
  return { next };
};

const setupServer = async (
  verifyToken: (token: string) => boolean | Promise<boolean> = token => token === 'secret',
): Promise<ITestServer> => {
  const adapter = new PhoneAdapter();
  await adapter.start();
  const server = createServer((_request, response) => {
    response.writeHead(200);
    response.end('ok');
  });
  const handle = attachPhoneSocket(server, adapter, { verifyToken });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `ws://127.0.0.1:${address.port}`;
  const cleanup = async (): Promise<void> => {
    await handle.close();
    await adapter.stop();
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  };
  return { url, adapter, server, handle, cleanup };
};

test('phone socket rejects missing and invalid tokens with 401', async () => {
  const { url, cleanup } = await setupServer();
  try {
    await assert.rejects(openClient(`${url}/ws/phone`), /401/);
    await assert.rejects(openClient(`${url}/ws/phone`, { headers: { Authorization: 'Bearer wrong' } }), /401/);
    await assert.rejects(openClient(`${url}/ws/phone?token=wrong`), /401/);
    await assert.rejects(openClient(`${url}/ws/phone`, { headers: { Authorization: 'Basic secret' } }), /401/);
  } finally {
    await cleanup();
  }
});

test('phone socket accepts Bearer and query tokens including async verification', async () => {
  const calls: string[] = [];
  const { url, cleanup } = await setupServer(async token => {
    calls.push(token);
    await delay(1);
    return token === 'secret';
  });
  let bearer: WebSocket | undefined;
  let query: WebSocket | undefined;
  try {
    bearer = await openClient(`${url}/ws/phone`, { headers: { Authorization: 'Bearer secret' } });
    query = await openClient(`${url}/ws/phone?token=secret`);
    assert.equal(bearer.readyState, WebSocket.OPEN);
    assert.equal(query.readyState, WebSocket.OPEN);
    assert.deepEqual(calls, ['secret', 'secret']);
  } finally {
    bearer?.close();
    query?.close();
    if (bearer) await waitForClose(bearer);
    if (query) await waitForClose(query);
    await cleanup();
  }
});

test('hello over the phone socket registers the device in the adapter', async () => {
  const { url, adapter, cleanup } = await setupServer();
  let ws: WebSocket | undefined;
  try {
    ws = await openClient(`${url}/ws/phone`, { headers: { Authorization: 'Bearer secret' } });
    const collector = createCollector(ws);
    ws.send(JSON.stringify({ type: 'hello', deviceId: '3001', name: 'Socket phone' }));
    const ack = await collector.next();
    assert.deepEqual(ack, {
      type: 'hello_ack',
      deviceId: '3001',
      name: 'Socket phone',
    });

    const devices = await adapter.listDevices();
    assert.equal(devices.length, 1);
    const device = devices[0]!;
    assert.equal(device.deviceId, '3001');
    assert.equal(device.name, 'Socket phone');
    assert.equal(device.ip, '127.0.0.1');
    assert.equal(device.online, true);
    assert.ok(device.entities.some(entity => entity.key === 'screen_brightness'));
  } finally {
    ws?.close();
    if (ws) await waitForClose(ws);
    await cleanup();
  }
});

test('adapter commands travel over the socket and accept command_result', async () => {
  const { url, adapter, cleanup } = await setupServer();
  let ws: WebSocket | undefined;
  try {
    ws = await openClient(`${url}/ws/phone?token=secret`);
    const collector = createCollector(ws);
    ws.send(JSON.stringify({ type: 'hello', deviceId: '3002', name: 'Command phone' }));
    const ack = await collector.next();
    assert.equal(ack.deviceId, '3002');

    const execution = adapter.execute({
      requestId: 'cmd-1',
      deviceId: '3002',
      entityKey: 'screen_brightness',
      value: 55,
    });
    const command = await collector.next();
    assert.deepEqual(command, {
      type: 'command',
      requestId: 'cmd-1',
      entityKey: 'screen_brightness',
      value: 55,
    });

    ws.send(JSON.stringify({ type: 'command_result', requestId: 'cmd-1', ok: true }));
    assert.deepEqual(await execution, { ok: true });

    const device = (await adapter.listDevices()).find(item => item.deviceId === '3002');
    const brightness = device?.entities.find(entity => entity.key === 'screen_brightness');
    assert.equal(brightness?.value, 55);
    assert.equal(brightness?.display, '55 %');
  } finally {
    ws?.close();
    if (ws) await waitForClose(ws);
    await cleanup();
  }
});

test('phone socket accepts numeric hello deviceId and rejects invalid ones', async () => {
  const { url, adapter, cleanup } = await setupServer();
  let ws: WebSocket | undefined;
  try {
    ws = await openClient(`${url}/ws/phone?token=secret`);
    const collector = createCollector(ws);
    ws.send(JSON.stringify({ type: 'hello', deviceId: 3004, name: 'Numeric phone' }));
    const ack = await collector.next();
    assert.deepEqual(ack, {
      type: 'hello_ack',
      deviceId: '3004',
      name: 'Numeric phone',
    });

    for (const deviceId of [0, 0xffffffff, '4294967295', 'phone:3005', 'abc', 0x100000000]) {
      ws.send(JSON.stringify({ type: 'hello', deviceId, name: 'Invalid' }));
      const error = await collector.next();
      assert.deepEqual(error, {
        type: 'error',
        error: 'deviceId must be an unsigned 32-bit integer',
      });
    }

    ws.close();
    await waitForClose(ws);
    ws = await openClient(`${url}/ws/phone?token=secret`);
    const maxCollector = createCollector(ws);
    ws.send(JSON.stringify({ type: 'hello', deviceId: 0xfffffffe, name: 'Max phone' }));
    const maxAck = await maxCollector.next();
    assert.deepEqual(maxAck, {
      type: 'hello_ack',
      deviceId: '4294967294',
      name: 'Max phone',
    });

    const devices = await adapter.listDevices();
    assert.deepEqual(devices.map(device => device.deviceId), ['3004', '4294967294']);
  } finally {
    ws?.close();
    if (ws) await waitForClose(ws);
    await cleanup();
  }
});

test('close terminates connections and removes the upgrade handler', async () => {
  const { url, server, handle, cleanup } = await setupServer();
  try {
    assert.equal(server.listenerCount('upgrade'), 1);
    const ws = await openClient(`${url}/ws/phone?token=secret`);
    const closed = waitForClose(ws);
    await handle.close();
    await closed;
    assert.equal(server.listenerCount('upgrade'), 0);
    await assert.rejects(openClient(`${url}/ws/phone?token=secret`));
  } finally {
    await cleanup();
  }
});

test('other upgrade paths remain available to other socket handlers', async () => {
  const { url, server, adapter, cleanup } = await setupServer();
  const otherWss = new WebSocketServer({ noServer: true });
  const seenPaths: string[] = [];
  const onUpgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;
    seenPaths.push(pathname);
    if (pathname !== '/other') return;
    otherWss.handleUpgrade(request, socket, head, other => {
      other.on('message', data => other.send(`echo:${data.toString()}`));
    });
  };
  server.on('upgrade', onUpgrade);
  let otherClient: WebSocket | undefined;
  let phoneClient: WebSocket | undefined;
  try {
    otherClient = await openClient(`${url}/other`);
    const echo = new Promise<string>(resolve => otherClient!.once('message', data => resolve(data.toString())));
    otherClient.send('hi');
    assert.equal(await echo, 'echo:hi');
    assert.ok(seenPaths.includes('/other'));

    await assert.rejects(openClient(`${url}/ws/phone`), /401/);

    phoneClient = await openClient(`${url}/ws/phone?token=secret`);
    const collector = createCollector(phoneClient);
    phoneClient.send(JSON.stringify({ type: 'hello', deviceId: '3003' }));
    const ack = await collector.next();
    assert.equal(ack.deviceId, '3003');
    assert.equal((await adapter.listDevices())[0]?.deviceId, '3003');
  } finally {
    otherClient?.close();
    phoneClient?.close();
    if (otherClient) await waitForClose(otherClient);
    if (phoneClient) await waitForClose(phoneClient);
    server.off('upgrade', onUpgrade);
    await new Promise<void>(resolve => otherWss.close(() => resolve()));
    await cleanup();
  }
});
