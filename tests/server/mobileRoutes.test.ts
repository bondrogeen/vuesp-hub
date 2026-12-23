import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import express from 'express';

import { createCloudService, type ICloudRuntime, type ICloudService } from '@server/modules/cloud/application/cloudService.ts';
import { createMobileRouter } from '@server/modules/mobile/api/mobileRoutes.ts';

const secretProvider = {
  encrypt: (value: string) => Buffer.from(value).toString('base64'),
  decrypt: (value: string) => Buffer.from(value, 'base64').toString(),
};

class FakeRuntime extends EventEmitter {
  getList() {
    return [];
  }

  send(): boolean {
    return true;
  }

  sendAll(): boolean {
    return true;
  }
}

const makeCloud = (options: {
  dataDirectory: string;
  fetchImpl?: typeof fetch;
}): ICloudService =>
  createCloudService({
    dataDirectory: options.dataDirectory,
    secretProvider,
    runtime: new FakeRuntime() as unknown as ICloudRuntime,
    getDeviceModel: async () => ({ getAll: () => [] }),
    fetchImpl:
      options.fetchImpl ??
      ((async () => {
        throw new Error('Unexpected cloud call');
      }) as typeof fetch),
  });

const waitFor = async <T>(fn: () => T | undefined, label: string, timeout = 3000): Promise<T> => {
  const started = Date.now();
  for (;;) {
    const value = fn();
    if (value !== undefined) return value;
    if (Date.now() - started > timeout) throw new Error(`timed out waiting for ${label}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

const startApi = async (cloud: ICloudService) => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/mobile', createMobileRouter(cloud));
  const server = createServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/mobile`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close(error => (error ? reject(error) : resolve()));
      }),
  };
};

test('POST /session issues a local session without accessToken or cloud config', async () => {
  const dataDirectory = mkdtempSync(path.join(tmpdir(), 'vuesp-mobile-'));
  const cloud = makeCloud({ dataDirectory });
  const api = await startApi(cloud);

  try {
    const bodies: Array<Record<string, unknown> | undefined> = [
      undefined,
      {},
      { accessToken: null },
      { accessToken: 123 },
      { accessToken: '' },
      { accessToken: '   ' },
      { accessToken: 'too-short' },
      { accessToken: 'x'.repeat(16) },
    ];

    const tokens = new Set<string>();
    for (const body of bodies) {
      const response = await fetch(`${api.url}/session`, {
        method: 'POST',
        ...(body === undefined
          ? {}
          : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      });
      assert.equal(response.status, 200, `unexpected status for ${JSON.stringify(body)}`);
      const session = (await response.json()) as Record<string, unknown>;
      assert.equal(typeof session.token, 'string');
      assert.ok((session.token as string).length >= 32);
      assert.equal(session.hubId, cloud.localHubId);
      assert.equal(session.name, null);
      tokens.add(session.token as string);

      const record = cloud.verifyMobileToken(session.token as string);
      assert.equal(record?.userId, 'local');
    }
    assert.equal(tokens.size, bodies.length, 'each local session gets its own token');

    const token = [...tokens][0]!;

    const unauthorized = await fetch(`${api.url}/hub`);
    assert.equal(unauthorized.status, 401);

    const hubResponse = await fetch(`${api.url}/hub`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(hubResponse.status, 200);
    const hub = (await hubResponse.json()) as Record<string, unknown>;
    assert.equal(hub.id, cloud.localHubId);
    assert.equal(hub.status, 'active');
  } finally {
    await api.close();
    await cloud.stop();
  }
});

test('POST /session falls back to a local session when the cloud rejects the token', async () => {
  const dataDirectory = mkdtempSync(path.join(tmpdir(), 'vuesp-mobile-'));
  writeFileSync(
    path.join(dataDirectory, 'cloud.json'),
    JSON.stringify({
      url: 'http://127.0.0.1:1',
      hubId: 'hub-cloud-1',
      name: 'Home',
      token: secretProvider.encrypt('hub-token'),
      pairedAt: '2026-01-01T00:00:00.000Z',
    })
  );

  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return {
      ok: false,
      status: 401,
      json: async () => ({ error: 'denied' }),
    } as Response;
  }) as typeof fetch;

  const cloud = makeCloud({ dataDirectory, fetchImpl });
  cloud.start();
  const api = await startApi(cloud);

  try {
    await waitFor(() => (cloud.status().lastError ? true : undefined), 'cloud connection failure');
    const response = await fetch(`${api.url}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken: 'invalid-but-long-access-token' }),
    });
    assert.equal(response.status, 200);
    const session = (await response.json()) as Record<string, unknown>;
    assert.equal(session.hubId, 'hub-cloud-1');
    assert.equal(session.name, 'Home');
    assert.equal(cloud.verifyMobileToken(session.token as string)?.userId, 'local');
    assert.deepEqual(calls, ['http://127.0.0.1:1/v1/auth/hub/access']);

    // A blank token must not hit the cloud at all.
    const local = await fetch(`${api.url}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken: '' }),
    });
    assert.equal(local.status, 200);
    assert.equal(calls.length, 1);

    const hubResponse = await fetch(`${api.url}/hub`, {
      headers: { Authorization: `Bearer ${String(session.token)}` },
    });
    assert.equal(hubResponse.status, 200);
    const hub = (await hubResponse.json()) as Record<string, unknown>;
    assert.equal(hub.id, 'hub-cloud-1');
  } finally {
    await api.close();
    await cloud.stop();
  }
});

