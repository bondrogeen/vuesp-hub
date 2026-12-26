import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { test } from 'node:test';
import WebSocket, { type RawData } from 'ws';

import { DeviceRuntime } from '@core/application/deviceRuntime.ts';
import type { ActionService } from '@core/application/actionService.ts';
import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { server } from '@server/app/server.ts';
import type { IAuthService, IAuthUser } from '@server/modules/auth/application/authService.ts';
import type { IMcpDeps } from '@server/modules/voice/mcp.ts';
import type {
  ILlmProvider,
  IProviderHealth,
  IAsrProvider,
  ITtsProvider,
  IVoiceProviders,
  TVoiceProvidersFactory,
} from '@server/modules/voice/providers.ts';
import {
  createVoiceProfilesStore,
  type IVoiceProfilesStore,
} from '@server/modules/voice/profilesStore.ts';
import { createVoiceSessionRegistry, type IVoiceSessionRegistry } from '@server/modules/voice/sessionRegistry.ts';
import { createVoiceSettings, type IVoiceSettingsFacade } from '@server/modules/voice/settings.ts';
import { attachVoiceWebSocket } from '@server/modules/voice/wsProxy.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

interface IFrame {
  binary: boolean;
  data: Buffer;
  json?: Record<string, unknown>;
}

const toBuffer = (data: RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(new Uint8Array(data));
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

const waitFor = async (check: () => boolean, label: string, ms = 5_000): Promise<void> => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${label}`);
};

const fakeHealth = async (): Promise<IProviderHealth> => ({ ok: true });

const createProviders = (): TVoiceProvidersFactory => {
  const asr: IAsrProvider = { transcribe: async () => 'Привет', health: fakeHealth };
  const tts: ITtsProvider = {
    synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(400, 1) }),
    health: fakeHealth,
  };
  const llm: ILlmProvider = {
    chat: async () => ({ content: 'Ответ', toolCalls: [] }),
    health: fakeHealth,
  };
  return () => ({
    asr,
    tts,
    llm,
    health: async () => ({ asr: { ok: true }, tts: { ok: true }, llm: { ok: true } }),
  } satisfies IVoiceProviders);
};

const fakeDeps: IMcpDeps = {
  loadEntities: async () => [],
  execute: async () => ({ status: 'accepted', pending: false }),
};

const makeHello = (overrides: {
  deviceId?: string;
  deviceKind?: 'esp32' | 'android' | 'usb' | 'web' | 'custom';
  localTts?: boolean;
  sampleRates?: number[];
} = {}): Record<string, unknown> => ({
  type: 'hello',
  protocol: 2,
  deviceId: overrides.deviceId ?? 'device-1',
  deviceKind: overrides.deviceKind ?? 'web',
  model: 'vuesp-hub-test',
  name: 'Test Web',
  firmware: '1.0.0',
  capabilities: {
    audio: {
      input: { format: 'pcm16', sampleRate: 16_000 },
      output: {
        format: 'pcm16',
        sampleRates: overrides.sampleRates ?? [16_000],
      },
    },
    tts: { local: overrides.localTts ?? false },
    display: { text: true },
    transport: 'web',
  },
});

interface IProxyHarnessOptions {
  auth?: IAuthService;
  settings?: IVoiceSettingsFacade;
  profilesStore?: IVoiceProfilesStore;
  sessions?: IVoiceSessionRegistry;
  handshakeTimeoutMs?: number;
  withDeps?: boolean;
}

const startProxy = async (options: IProxyHarnessOptions = {}) => {
  const httpServer: HttpServer = createServer();
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Proxy failed to bind');
  const settings = options.settings ?? createVoiceSettings();
  const profilesStore = options.profilesStore ?? createVoiceProfilesStore({ defaultSettings: () => settings.get() });
  const sessions = options.sessions ?? createVoiceSessionRegistry();
  const proxy = attachVoiceWebSocket(httpServer, {
    ...(options.auth ? { auth: options.auth } : {}),
    ...(options.handshakeTimeoutMs !== undefined ? { handshakeTimeoutMs: options.handshakeTimeoutMs } : {}),
    voice: {
      settings,
      profilesStore,
      sessions,
      ...(options.withDeps === false ? {} : { deps: fakeDeps }),
      providers: createProviders(),
    },
  });
  return {
    url: `ws://127.0.0.1:${address.port}/ws/voice`,
    settings,
    profilesStore,
    sessions,
    close: () => new Promise<void>(resolve => {
      proxy.close();
      httpServer.closeAllConnections?.();
      httpServer.close(() => resolve());
    }),
  };
};

const connectClient = async (url: string, headers?: Record<string, string>) => {
  const client = new WebSocket(url, headers === undefined ? {} : { headers });
  client.on('error', () => {});
  const frames: IFrame[] = [];
  let closeCode: number | undefined;
  client.on('close', code => {
    closeCode = code;
  });
  client.on('message', (data, isBinary) => {
    const buffer = toBuffer(data);
    if (isBinary) {
      frames.push({ binary: true, data: buffer });
      return;
    }
    const text = buffer.toString('utf8');
    let json: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // Keep raw text for diagnostics.
    }
    frames.push({ binary: false, data: buffer, ...(json ? { json } : {}) });
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Client open timed out')), 5_000);
    client.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  const jsonFrames = (type?: string): Array<Record<string, unknown>> =>
    frames
      .filter(frame => !frame.binary && frame.json)
      .map(frame => frame.json!)
      .filter(frame => type === undefined || frame.type === type);
  return { client, frames, jsonFrames, closeCode: () => closeCode };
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

const expectReady = async (url: string, headers?: Record<string, string>): Promise<void> => {
  const { client, jsonFrames } = await connectClient(url, headers);
  try {
    client.send(JSON.stringify(makeHello()));
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    const ready = jsonFrames('ready')[0];
    assert.equal(ready?.protocol, 2);
    assert.equal(ready?.type, 'ready');
  } finally {
    client.terminate();
  }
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

test('hello handshake registers endpoint, sends ready v2 and tracks active sessions', async () => {
  const proxy = await startProxy();
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    client.send(JSON.stringify(makeHello({ sampleRates: [24_000, 16_000, 24_000] })));
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    const ready = jsonFrames('ready')[0]!;
    assert.equal(ready.type, 'ready');
    assert.equal(ready.protocol, 2);
    assert.equal(ready.cancel, true);
    assert.equal(ready.endpointId, 'web:device-1');
    assert.equal(typeof ready.sessionId, 'string');
    assert.deepEqual(ready.profile, {
      id: 'default',
      name: 'Default',
      ttsOutput: 'hub',
      tts: {
        provider: 'sherpa',
        model: 'vits-piper-ru_RU-dmitri-medium',
        voice: 'dmitri',
        sampleRate: 22_050,
      },
    });

    const endpoints = proxy.profilesStore.listEndpoints();
    assert.equal(endpoints.length, 1);
    assert.equal(endpoints[0]?.id, 'web:device-1');
    assert.equal(endpoints[0]?.name, 'Test Web');
    assert.deepEqual(endpoints[0]?.capabilities.audio.output.sampleRates, [16_000, 24_000]);

    const active = proxy.sessions.list();
    assert.equal(active.length, 1);
    assert.equal(active[0]?.sessionId, ready.sessionId);
    assert.equal(active[0]?.endpointId, 'web:device-1');
    assert.equal(active[0]?.profileId, null);
    assert.equal(active[0]?.profileName, 'Default');
    assert.equal(active[0]?.ttsOutput, 'hub');

    client.close();
    await waitFor(() => proxy.sessions.list().length === 0, 'session removed on close');
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('hello endpointId does not duplicate deviceKind prefix', async () => {
  const proxy = await startProxy();
  try {
    const prefixed = await connectClient(proxy.url);
    try {
      prefixed.client.send(JSON.stringify(makeHello({ deviceId: 'esp32:kitchen-1', deviceKind: 'esp32' })));
      await waitFor(() => prefixed.jsonFrames('ready').length === 1, 'prefixed ready');
      assert.equal(prefixed.jsonFrames('ready')[0]?.endpointId, 'esp32:kitchen-1');
      assert.equal(proxy.sessions.list()[0]?.endpointId, 'esp32:kitchen-1');
      assert.ok(proxy.profilesStore.getEndpoint('esp32:kitchen-1'));
    } finally {
      prefixed.client.terminate();
    }

    const raw = await connectClient(proxy.url);
    try {
      raw.client.send(JSON.stringify(makeHello({ deviceId: 'raw-id', deviceKind: 'esp32' })));
      await waitFor(() => raw.jsonFrames('ready').length === 1, 'raw ready');
      assert.equal(raw.jsonFrames('ready')[0]?.endpointId, 'esp32:raw-id');
    } finally {
      raw.client.terminate();
    }
    assert.deepEqual(
      proxy.profilesStore.listEndpoints().map(endpoint => endpoint.id).sort(),
      ['esp32:kitchen-1', 'esp32:raw-id'],
    );
  } finally {
    await proxy.close();
  }
});

test('invalid hello, binary before hello and hello timeout close with invalid_hello', async () => {
  const proxy = await startProxy({ handshakeTimeoutMs: 80 });
  try {
    for (const first of [
      Buffer.from([1, 2, 3, 4]),
      'not-json',
      JSON.stringify({ type: 'hello', protocol: 1 }),
      JSON.stringify({ ...makeHello(), deviceId: 'bad id!' }),
      JSON.stringify({ type: 'activate' }),
    ]) {
      const { client, jsonFrames, closeCode } = await connectClient(proxy.url);
      try {
        if (Buffer.isBuffer(first)) client.send(first, { binary: true });
        else client.send(first);
        await waitFor(() => jsonFrames('error').length === 1, 'invalid_hello error');
        assert.equal(jsonFrames('error')[0]?.code, 'invalid_hello');
        await waitFor(() => closeCode() !== undefined, 'close after invalid hello');
        assert.equal(closeCode(), 1008);
      } finally {
        client.terminate();
      }
    }

    const { client, jsonFrames, closeCode } = await connectClient(proxy.url);
    try {
      await waitFor(() => jsonFrames('error').length === 1, 'timeout error');
      assert.equal(jsonFrames('error')[0]?.code, 'invalid_hello');
      await waitFor(() => closeCode() !== undefined, 'close after timeout');
      assert.equal(closeCode(), 1008);
    } finally {
      client.terminate();
    }
    assert.equal(proxy.profilesStore.listEndpoints().length, 0);
    assert.equal(proxy.sessions.list().length, 0);
  } finally {
    await proxy.close();
  }
});

test('endpoint profile overrides effective settings and ready profile', async () => {
  const settings = createVoiceSettings();
  const profilesStore = createVoiceProfilesStore({ defaultSettings: () => settings.get() });
  const profile = profilesStore.createProfile({
    name: 'Silent',
    overrides: { tts: { output: 'none' }, vad: { silenceMs: 600 } },
  });
  profilesStore.upsertEndpoint({
    type: 'hello',
    protocol: 2,
    deviceId: 'profile-device',
    deviceKind: 'web',
    model: 'vuesp-hub-test',
    capabilities: {
      audio: {
        input: { format: 'pcm16', sampleRate: 16_000 },
        output: { format: 'pcm16', sampleRates: [16_000] },
      },
      tts: { local: false },
    },
  });
  profilesStore.updateEndpoint('web:profile-device', { profileId: profile.id });
  const proxy = await startProxy({ settings, profilesStore });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    client.send(JSON.stringify(makeHello({ deviceId: 'profile-device' })));
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    const ready = jsonFrames('ready')[0]!;
    assert.deepEqual(ready.profile, {
      id: profile.id,
      name: 'Silent',
      ttsOutput: 'none',
      tts: {
        provider: 'sherpa',
        model: 'vits-piper-ru_RU-dmitri-medium',
        voice: 'dmitri',
        sampleRate: 22_050,
      },
    });
    assert.equal(proxy.sessions.list()[0]?.profileId, profile.id);
    assert.equal(proxy.sessions.list()[0]?.ttsOutput, 'none');

    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end without audio');
    assert.equal(jsonFrames('answer')[0]?.tts, 'none');
    assert.equal(jsonFrames('tts_start').length, 0);
    assert.equal(frames.filter(frame => frame.binary).length, 0);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('client output falls back to hub when endpoint has no local TTS', async () => {
  const settings = createVoiceSettings();
  settings.save({ tts: { output: 'client' } });
  const proxy = await startProxy({ settings });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    client.send(JSON.stringify(makeHello({ localTts: false })));
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    const ready = jsonFrames('ready')[0]!;
    assert.equal((ready.profile as { ttsOutput?: string }).ttsOutput, 'hub');
    assert.equal(proxy.sessions.list()[0]?.ttsOutput, 'hub');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end hub');
    assert.equal(jsonFrames('answer')[0]?.tts, 'hub');
    assert.ok(frames.some(frame => frame.binary));
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('reconnecting the same endpoint replaces the previous active session', async () => {
  const proxy = await startProxy();
  const first = await connectClient(proxy.url);
  const second = await connectClient(proxy.url);
  try {
    first.client.send(JSON.stringify(makeHello({ deviceId: 'same-device' })));
    await waitFor(() => first.jsonFrames('ready').length === 1, 'first ready');
    const firstSessionId = first.jsonFrames('ready')[0]?.sessionId;
    assert.equal(proxy.sessions.list().length, 1);

    second.client.send(JSON.stringify(makeHello({ deviceId: 'same-device' })));
    await waitFor(() => second.jsonFrames('ready').length === 1, 'second ready');
    const secondSessionId = second.jsonFrames('ready')[0]?.sessionId;
    assert.notEqual(firstSessionId, secondSessionId);
    await waitFor(() => first.closeCode() !== undefined, 'first client closed');
    assert.equal(proxy.sessions.list().length, 1);
    assert.equal(proxy.sessions.list()[0]?.sessionId, secondSessionId);
    assert.equal(proxy.profilesStore.listEndpoints().length, 1);

    second.client.close();
    await waitFor(() => proxy.sessions.list().length === 0, 'session removed after second close');
  } finally {
    first.client.terminate();
    second.client.terminate();
    await proxy.close();
  }
});

test('requires a valid session cookie when auth is configured', async () => {
  const proxy = await startProxy({ auth: fakeAuth });
  try {
    assert.equal(await expectRejected(proxy.url), 401);
    assert.equal(await expectRejected(proxy.url, { cookie: 'vuesp_session=bad-token' }), 401);
    assert.equal(await expectRejected(proxy.url, { cookie: 'other=1' }), 401);
    assert.equal(await expectRejected(proxy.url, { cookie: 'vuesp_session=password-change' }), 401);

    await expectReady(proxy.url, { cookie: 'other=1; vuesp_session=valid-token' });
  } finally {
    await proxy.close();
  }
});

test('accepts Bearer auth for devices with VUESP_VOICE_TOKEN or a session token', async () => {
  const proxy = await startProxy({ auth: fakeAuth });
  try {
    await withVoiceToken('device-secret', async () => {
      await expectReady(proxy.url, { authorization: 'Bearer device-secret' });
      await expectReady(proxy.url, { authorization: 'Bearer valid-token' });
      assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer device-secreX' }), 401);
      assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer ' }), 401);
      assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer' }), 401);
      assert.equal(await expectRejected(proxy.url, { authorization: 'Basic device-secret' }), 401);
    });

    await withVoiceToken(undefined, async () => {
      await expectReady(proxy.url, { authorization: 'Bearer valid-token' });
      assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer bad-token' }), 401);
      assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer password-change' }), 401);
      assert.equal(await expectRejected(proxy.url, { authorization: 'Bearer ' }), 401);
    });
  } finally {
    await proxy.close();
  }
});

test('server() keeps /ws/voice upgrades working alongside Socket.IO without moduleHost', async () => {
  const port = await freePort();
  const store = {
    getAll: async () => [],
    getById: async () => undefined,
    create: async (data: Record<string, unknown>) => ({ id: 1, ...data }),
    update: async () => null,
    delete: async () => undefined,
  };
  const objects = {
    snapshotView: () => ({ devices: [] }),
  } as unknown as ObjectRegistry;
  const actions = {
    execute: async () => ({ requestId: 'r', status: 'accepted', pending: false, commands: [], at: 1 }),
  } as unknown as ActionService;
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
    objects,
    actions,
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

  const { client, jsonFrames } = await connectClient(`ws://127.0.0.1:${port}/ws/voice`);
  try {
    client.send(JSON.stringify(makeHello({ deviceId: 'server-test' })));
    await waitFor(() => jsonFrames('ready').length === 1, 'ready through server()');
    assert.equal(jsonFrames('ready')[0]?.protocol, 2);
    assert.equal(jsonFrames('ready')[0]?.endpointId, 'web:server-test');
  } finally {
    client.terminate();
    await runtime.closeExpress();
  }
});
