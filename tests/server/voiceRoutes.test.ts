import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import type { ActionService, IActionRequest } from '@core/application/actionService.ts';
import type { IEntity, ObjectRegistry } from '@core/application/objectRegistry.ts';
import { createVoiceRouter } from '@server/modules/voice/routes.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

const setEnv = (key: string, value: string | undefined): void => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

const withVoiceEnv = async <T>(
  env: { token?: string; allowOpen?: string },
  run: () => Promise<T>,
): Promise<T> => {
  const previousToken = process.env.VUESP_VOICE_TOKEN;
  const previousAllowOpen = process.env.VUESP_VOICE_ALLOW_OPEN;
  setEnv('VUESP_VOICE_TOKEN', env.token);
  setEnv('VUESP_VOICE_ALLOW_OPEN', env.allowOpen);
  try {
    return await run();
  } finally {
    setEnv('VUESP_VOICE_TOKEN', previousToken);
    setEnv('VUESP_VOICE_ALLOW_OPEN', previousAllowOpen);
  }
};

const startVoiceApi = async () => {
  const entities: IEntity[] = [{
    id: 'dev-1/light.main',
    deviceId: 'dev-1',
    key: 'light.main',
    name: 'Свет',
    type: 'button',
    entityType: 'switch',
    icon: 'mdi:lightbulb',
    available: true,
    get: { value: false, status: 'live', updatedAt: 1, lastChanged: 1 },
    set: { kind: 'native', pending: false, status: 'idle', ack: 'state', queue: false, constraints: {} },
  }];
  const objects = {
    snapshotView: () => ({
      devices: [{ deviceId: 'dev-1', name: 'Panel', online: true, entities }],
    }),
  } as unknown as ObjectRegistry;

  const calls: Array<Pick<IActionRequest, 'deviceId' | 'entityKey' | 'value' | 'source'>> = [];
  const actions = {
    execute: async (input: IActionRequest) => {
      calls.push({
        deviceId: input.deviceId,
        entityKey: input.entityKey,
        value: input.value,
        source: input.source,
      });
      return {
        requestId: 'r-1',
        status: 'accepted',
        pending: false,
        commands: [],
        at: 1,
      };
    },
  } as unknown as ActionService;

  const stores: Record<string, Array<Record<string, unknown>>> = {
    areas: [{ id: 1, name: 'Кухня' }],
    areaAssignments: [{ id: 1, areaId: 1, targetId: 'dev-1' }],
  };
  const storeModel = ((key: string) => ({
    getAll: async () => stores[key] ?? [],
  })) as unknown as TStoreModelFactory;

  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice', createVoiceRouter({ objects, actions, storeModel }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/voice/mcp/assist`,
    calls,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => (error ? reject(error) : resolve()));
    }),
  };
};

test('voice MCP route enforces the Bearer token and proxies tool calls', async () => {
  await withVoiceEnv({ token: 'secret-token', allowOpen: '1' }, async () => {
    const api = await startVoiceApi();
    const post = (body: unknown, token?: string) => fetch(api.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    });

    try {
      const withoutAuth = await post({ jsonrpc: '2.0', id: 1, method: 'ping' });
      assert.equal(withoutAuth.status, 401);
      assert.deepEqual(await withoutAuth.json(), { error: 'Unauthorized' });

      const wrongScheme = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: 'secret-token' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(wrongScheme.status, 401);

      const wrongToken = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'wrong-token');
      assert.equal(wrongToken.status, 401);

      const sameLengthWrongToken = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'secret-tokeX');
      assert.equal(sameLengthWrongToken.status, 401);

      const ping = await post({ jsonrpc: '2.0', id: 1, method: 'ping' }, 'secret-token');
      assert.equal(ping.status, 200);
      assert.deepEqual(await ping.json(), { jsonrpc: '2.0', id: 1, result: {} });

      const notification = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, 'secret-token');
      assert.equal(notification.status, 202);
      assert.equal(await notification.text(), '');

      const nonObject = await post([1, 2], 'secret-token');
      assert.equal(nonObject.status, 400);
      assert.deepEqual(await nonObject.json(), { error: 'Invalid JSON-RPC message' });

      const get = await fetch(api.url, {
        headers: { authorization: 'Bearer secret-token' },
      });
      assert.equal(get.status, 405);
      assert.equal(get.headers.get('allow'), 'POST');
      assert.deepEqual(await get.json(), { error: 'Method not allowed' });

      const turnOn = await post({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'intent__HassTurnOn', arguments: { name: 'Свет' } },
      }, 'secret-token');
      assert.equal(turnOn.status, 200);
      const turnOnBody = await turnOn.json() as {
        result: { content: Array<{ text: string }>; isError: boolean };
      };
      assert.equal(turnOnBody.result.isError, false);
      assert.match(turnOnBody.result.content[0]!.text, /action_done/);
      assert.deepEqual(api.calls, [{
        deviceId: 'dev-1',
        entityKey: 'light.main',
        value: true,
        source: 'voice',
      }]);
    } finally {
      await api.close();
    }
  });
});

test('voice MCP route is disabled without a token unless VUESP_VOICE_ALLOW_OPEN=1', async () => {
  await withVoiceEnv({ token: undefined, allowOpen: undefined }, async () => {
    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    const api = await startVoiceApi();
    try {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
      const first = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(first.status, 503);
      assert.deepEqual(await first.json(), {
        error: 'Voice MCP endpoint is disabled: set VUESP_VOICE_TOKEN',
      });

      const notification = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      assert.equal(notification.status, 503);

      const second = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(second.status, 503);
      assert.equal(
        warnings.filter(args => String(args[0]).includes('Voice MCP endpoint is disabled')).length,
        1,
      );
    } finally {
      await api.close();
      console.warn = originalWarn;
    }
  });

  await withVoiceEnv({ token: undefined, allowOpen: '0' }, async () => {
    const originalWarn = console.warn;
    console.warn = () => {};
    const api = await startVoiceApi();
    try {
      const response = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
      });
      assert.equal(response.status, 503);
    } finally {
      await api.close();
      console.warn = originalWarn;
    }
  });
});

test('voice MCP route is open when VUESP_VOICE_ALLOW_OPEN=1 and no token is set', async () => {
  await withVoiceEnv({ token: undefined, allowOpen: '1' }, async () => {
    const warnings: unknown[][] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };
    const api = await startVoiceApi();
    try {
      const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' });
      const first = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(first.status, 200);
      assert.deepEqual(await first.json(), { jsonrpc: '2.0', id: 1, result: {} });

      const notification = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      });
      assert.equal(notification.status, 202);

      const second = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
      assert.equal(second.status, 200);
      assert.equal(
        warnings.filter(args => String(args[0]).includes('Voice MCP endpoint is open')).length,
        1,
      );
    } finally {
      await api.close();
      console.warn = originalWarn;
    }
  });
});
