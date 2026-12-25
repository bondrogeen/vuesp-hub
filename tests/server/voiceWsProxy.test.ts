import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { test } from 'node:test';
import WebSocket, { WebSocketServer, type RawData } from 'ws';

import { DeviceRuntime } from '@core/application/deviceRuntime.ts';
import { server } from '@server/app/server.ts';
import type { IAuthService, IAuthUser } from '@server/modules/auth/application/authService.ts';
import { attachVoiceWebSocket } from '@server/modules/voice/wsProxy.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

interface IFrame {
  binary: boolean;
  data: Buffer;
}

const toBuffer = (data: RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
};

const timeout = <T>(promise: Promise<T>, label: string, ms = 5_000): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const waitForEvent = (emitter: WebSocket, event: 'open' | 'close', label: string): Promise<void> =>
  timeout(new Promise<void>(resolve => {
    emitter.once(event, () => resolve());
  }), label);

const withGatewayUrl = async <T>(url: string, run: () => Promise<T>): Promise<T> => {
  const previous = process.env.VUESP_VOICE_GATEWAY_URL;
  process.env.VUESP_VOICE_GATEWAY_URL = url;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.VUESP_VOICE_GATEWAY_URL;
    else process.env.VUESP_VOICE_GATEWAY_URL = previous;
  }
};

const withVoiceToken = async <T>(token: string | undefined, run: () => Promise<T>): Promise<T> => {
  const previous = process.env.VUESP_VOICE_TOKEN;
  if (token === undefined) delete process.env.VUESP_VOICE_TOKEN;
  else process.env.VUESP_VOICE_TOKEN = token;
  try {
    return await run();
  } finally {
    if (previous === undefined) delete process.env.VUESP_VOICE_TOKEN;
    else process.env.VUESP_VOICE_TOKEN = previous;
  }
};

const startGateway = async () => {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise<void>((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  const address = wss.address();
  if (!address || typeof address === 'string') throw new Error('Gateway failed to bind');
  return {
    wss,
    url: `ws://127.0.0.1:${address.port}`,
    close: () => new Promise<void>(resolve => {
      for (const client of wss.clients) client.terminate();
      wss.close(() => resolve());
    }),
  };
};

const startProxy = async (options: { auth?: IAuthService } = {}) => {
  const httpServer: HttpServer = createServer();
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Proxy failed to bind');
  const proxy = attachVoiceWebSocket(httpServer, options);
  return {
    url: `ws://127.0.0.1:${address.port}/ws/voice`,
    close: () => new Promise<void>(resolve => {
      proxy.close();
      httpServer.closeAllConnections?.();
      httpServer.close(() => resolve());
    }),
  };
};

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const probe = createNetServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address();
    if (!address || typeof address === 'string') {
      probe.close();
      reject(new Error('Probe server failed to bind'));
      return;
    }
    const port = address.port;
    probe.close(error => (error ? reject(error) : resolve(port)));
  });
});

const expectEcho = async (url: string, headers?: Record<string, string>): Promise<void> => {
  const client = new WebSocket(url, headers === undefined ? {} : { headers });
  client.on('error', () => {});
  try {
    await waitForEvent(client, 'open', 'client open');
    const echoed = timeout(new Promise<string>((resolve, reject) => {
      client.once('message', (data, isBinary) => {
        if (isBinary) reject(new Error('Unexpected binary frame'));
        else resolve(toBuffer(data).toString('utf8'));
      });
    }), 'echoed frame');
    client.send('ping');
    assert.equal(await echoed, 'ping');
  } finally {
    client.terminate();
  }
};

const expectRejected = (
  url: string,
  headers?: Record<string, string>,
): Promise<number> => timeout(new Promise<number>((resolve, reject) => {
  let settled = false;
  const client = new WebSocket(url, headers === undefined ? {} : { headers });
  client.on('unexpected-response', (_request, response) => {
    if (settled) return;
    settled = true;
    resolve(response.statusCode ?? 0);
    response.resume();
    client.terminate();
  });
  client.on('open', () => {
    if (settled) return;
    settled = true;
    client.terminate();
    reject(new Error('Expected the upgrade to be rejected'));
  });
  client.on('error', () => {
    if (settled) return;
    settled = true;
    reject(new Error('Expected an HTTP error response'));
  });
}), 'rejected upgrade');

const fakeAuthUser = (mustChangePassword = false): IAuthUser => ({
  id: 1,
  username: 'admin',
  role: 'admin',
  pages: null,
  mustChangePassword,
});

const fakeAuth = {
  verify(token: string | undefined) {
    if (token === 'valid-token') return fakeAuthUser(false);
    if (token === 'password-change') return fakeAuthUser(true);
    return null;
  },
} as unknown as IAuthService;

test('proxies text and binary WebSocket frames in both directions', async () => {
  const gateway = await startGateway();
  try {
    await withGatewayUrl(gateway.url, async () => {
      let upstream: WebSocket | undefined;
      const upstreamFrames: IFrame[] = [];
      let resolveUpstreamConnection!: () => void;
      const upstreamConnected = new Promise<void>(resolve => {
        resolveUpstreamConnection = resolve;
      });
      let resolveUpstreamFrames!: () => void;
      const upstreamFramesReceived = new Promise<void>(resolve => {
        resolveUpstreamFrames = resolve;
      });
      gateway.wss.on('connection', socket => {
        upstream = socket;
        socket.on('message', (data, isBinary) => {
          upstreamFrames.push({ binary: isBinary, data: toBuffer(data) });
          if (upstreamFrames.length === 2) resolveUpstreamFrames();
        });
        resolveUpstreamConnection();
      });

      const proxy = await startProxy();
      const client = new WebSocket(proxy.url);
      client.on('error', () => {});
      const clientFrames: IFrame[] = [];
      let resolveClientFrames!: () => void;
      const clientFramesReceived = new Promise<void>(resolve => {
        resolveClientFrames = resolve;
      });
      client.on('message', (data, isBinary) => {
        clientFrames.push({ binary: isBinary, data: toBuffer(data) });
        if (clientFrames.length === 2) resolveClientFrames();
      });

      try {
        await Promise.all([
          waitForEvent(client, 'open', 'client open'),
          timeout(upstreamConnected, 'upstream connection'),
        ]);
        assert.ok(upstream);

        client.send('hello');
        client.send(Buffer.from([1, 2, 3, 4]), { binary: true });
        await timeout(upstreamFramesReceived, 'upstream frames');

        assert.equal(upstreamFrames[0]!.binary, false);
        assert.equal(upstreamFrames[0]!.data.toString('utf8'), 'hello');
        assert.equal(upstreamFrames[1]!.binary, true);
        assert.deepEqual(upstreamFrames[1]!.data, Buffer.from([1, 2, 3, 4]));

        upstream.send('world');
        upstream.send(Buffer.from([9, 8, 7]), { binary: true });
        await timeout(clientFramesReceived, 'client frames');

        assert.equal(clientFrames[0]!.binary, false);
        assert.equal(clientFrames[0]!.data.toString('utf8'), 'world');
        assert.equal(clientFrames[1]!.binary, true);
        assert.deepEqual(clientFrames[1]!.data, Buffer.from([9, 8, 7]));
      } finally {
        client.terminate();
        upstream?.terminate();
        await proxy.close();
      }
    });
  } finally {
    await gateway.close();
  }
});

test('server() keeps /ws/voice upgrades working alongside Socket.IO without moduleHost', async () => {
  const gateway = await startGateway();
  try {
    await withGatewayUrl(gateway.url, async () => {
      const upstreamSockets: WebSocket[] = [];
      let resolveUpstreamConnection!: (socket: WebSocket) => void;
      const upstreamConnected = new Promise<WebSocket>(resolve => {
        resolveUpstreamConnection = resolve;
      });
      gateway.wss.on('connection', socket => {
        upstreamSockets.push(socket);
        socket.on('message', (data, isBinary) => {
          socket.send(data, { binary: isBinary });
        });
        resolveUpstreamConnection(socket);
      });

      const port = await freePort();
      const store = {
        getAll: async () => [],
        getById: async () => undefined,
        create: async (data: Record<string, unknown>) => ({ id: 1, ...data }),
        update: async () => null,
        delete: async () => undefined,
      };
      const runtime = server({
        deviceRuntime: new DeviceRuntime({
          loadDevices: async () => [],
          createConnections: () => {
            throw new Error('Device runtime should not start in this test');
          },
        }),
        getDeviceModel: async () => ({} as never),
        storeModel: (() => store) as unknown as TStoreModelFactory,
        serialSettingsStore: {
          get: () => undefined,
          set: () => {},
        },
        host: '127.0.0.1',
        port,
      });

      const originalLog = console.log;
      console.log = () => {};
      try {
        await runtime.createExpress();
      } finally {
        console.log = originalLog;
      }

      const client = new WebSocket(`ws://127.0.0.1:${port}/ws/voice`);
      client.on('error', () => {});
      try {
        await Promise.all([
          waitForEvent(client, 'open', 'client open via server()'),
          timeout(upstreamConnected, 'upstream connection via server()'),
        ]);
        const echoed = timeout(new Promise<string>(resolve => {
          client.once('message', (data, isBinary) => {
            resolve(isBinary ? 'binary' : toBuffer(data).toString('utf8'));
          });
        }), 'echo through server()');
        client.send('ping through server');
        assert.equal(await echoed, 'ping through server');
        assert.equal(upstreamSockets.length, 1);
      } finally {
        client.terminate();
        for (const socket of upstreamSockets) socket.terminate();
        await runtime.closeExpress();
      }
    });
  } finally {
    await gateway.close();
  }
});

test('requires a valid session cookie when auth is configured and closes upstream with the client', async () => {
  const gateway = await startGateway();
  try {
    await withGatewayUrl(gateway.url, async () => {
      const upstreamSockets: WebSocket[] = [];
      let resolveUpstreamConnection!: (socket: WebSocket) => void;
      const upstreamConnected = new Promise<WebSocket>(resolve => {
        resolveUpstreamConnection = resolve;
      });
      gateway.wss.on('connection', socket => {
        upstreamSockets.push(socket);
        resolveUpstreamConnection(socket);
      });

      const proxy = await startProxy({ auth: fakeAuth });
      try {
        assert.equal(await expectRejected(proxy.url), 401);
        assert.equal(await expectRejected(proxy.url, { cookie: 'vuesp_session=bad-token' }), 401);
        assert.equal(await expectRejected(proxy.url, { cookie: 'other=1' }), 401);
        assert.equal(await expectRejected(proxy.url, { cookie: 'vuesp_session=password-change' }), 401);
        assert.equal(upstreamSockets.length, 0);

        const client = new WebSocket(proxy.url, {
          headers: { cookie: 'other=1; vuesp_session=valid-token' },
        });
        client.on('error', () => {});
        try {
          await Promise.all([
            waitForEvent(client, 'open', 'client open with cookie'),
            timeout(upstreamConnected, 'upstream connection'),
          ]);
          const upstream = upstreamSockets[0];
          assert.ok(upstream);

          const upstreamClosed = new Promise<void>(resolve => {
            upstream.once('close', () => resolve());
          });
          client.close();
          await timeout(upstreamClosed, 'upstream close on client close');
        } finally {
          client.terminate();
        }
      } finally {
        for (const socket of upstreamSockets) socket.terminate();
        await proxy.close();
      }
    });
  } finally {
    await gateway.close();
  }
});

test('accepts Bearer auth for devices with VUESP_VOICE_TOKEN or a session token', async () => {
  const gateway = await startGateway();
  try {
    await withGatewayUrl(gateway.url, async () => {
      const upstreamSockets: WebSocket[] = [];
      gateway.wss.on('connection', socket => {
        upstreamSockets.push(socket);
        socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
      });

      const proxy = await startProxy({ auth: fakeAuth });
      try {
        await withVoiceToken('device-secret', async () => {
          await expectEcho(proxy.url, { authorization: 'Bearer device-secret' });
          await expectEcho(proxy.url, { authorization: 'Bearer valid-token' });
          assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer device-secreX' }), 401);
          assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer ' }), 401);
          assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer' }), 401);
          assert.equal(await expectRejected(proxy.url, { authorization: 'Basic device-secret' }), 401);
        });

        await withVoiceToken(undefined, async () => {
          await expectEcho(proxy.url, { authorization: 'Bearer valid-token' });
          assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer bad-token' }), 401);
          assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer password-change' }), 401);
          assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer ' }), 401);
        });

        assert.ok(upstreamSockets.length >= 3);
      } finally {
        for (const socket of upstreamSockets) socket.terminate();
        await proxy.close();
      }
    });
  } finally {
    await gateway.close();
  }
});
