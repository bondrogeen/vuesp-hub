import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import type { ScriptRuntime } from '@core/application/scriptRuntime.ts';
import { createDefaultScriptPermissions } from '@core/application/scriptPermissions.ts';
import { createScriptsRouter } from '@server/modules/scripts/api/scriptRoutes.ts';
import type { IStoreEntity, IStoreModel, TStoreModelFactory } from '@shared/stores/types.ts';

const memoryStore = (): TStoreModelFactory => (): IStoreModel => {
  const items: IStoreEntity[] = [];
  return {
    async getAll() { return [...items]; },
    async getById(id) { return items.find(item => item.id === id); },
    async create(data) { const item = { ...data, id: items.length + 1 } as IStoreEntity; items.push(item); return item; },
    async update(id, data) { const i = items.findIndex(item => item.id === id); if (i < 0) return null; items[i] = { ...items[i], ...data }; return items[i]; },
    async delete(id) { const i = items.findIndex(item => item.id === id); return i < 0 ? undefined : items.splice(i, 1)[0]; },
  };
};

const startApi = async () => {
  const runs: unknown[] = [];
  const runtime = {
    run: async (options: unknown) => {
      runs.push(options);
      const { code } = options as { code: string };
      return { ok: true, durationMs: 1, logs: [], output: code.length };
    },
  } as unknown as ScriptRuntime;
  const app = express();
  app.use(express.json());
  app.use('/api/v1/scripts', createScriptsRouter(runtime, memoryStore()));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('bind failed');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/scripts`,
    runs,
    close: () => new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve()))),
  };
};

const jsonPost = (url: string, body: unknown) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('script API creates and runs a script', async () => {
  const api = await startApi();
  try {
    const created = await jsonPost(api.url, { name: 'Demo', code: 'return 1 + 1' });
    assert.equal(created.status, 201);
    const body = await created.json();
    assert.equal(body.script.timeoutMs, 2_000);
    assert.equal(body.script.memoryMb, 16);
    assert.equal(body.script.enabled, true);
    assert.deepEqual(body.script.permissions, createDefaultScriptPermissions());

    const run = await fetch(`${api.url}/${body.script.id}/run`, { method: 'POST' });
    assert.equal(run.status, 200);
    assert.equal((await run.json()).result.ok, true);

    const options = api.runs[0] as {
      scriptId?: number;
      name?: string;
      permissions?: unknown;
      timeoutMs?: number;
      memoryMb?: number;
    };
    assert.equal(options.scriptId, body.script.id);
    assert.equal(options.name, 'Demo');
    assert.deepEqual(options.permissions, createDefaultScriptPermissions());
    assert.equal(options.timeoutMs, 2_000);
    assert.equal(options.memoryMb, 16);
  } finally {
    await api.close();
  }
});

test('script API stores normalized permissions and limits', async () => {
  const api = await startApi();
  try {
    const created = await jsonPost(api.url, {
      name: 'Writer',
      code: 'return 1',
      timeoutMs: 5_000,
      memoryMb: 32,
      enabled: false,
      permissions: {
        entities: { write: true },
        vars: { write: true },
        files: { read: true, write: true, quotaMb: 2 },
        http: { enabled: true, allow: ['Example.COM', '*.example.org'], methods: ['get', 'post', 'get'] },
        scripts: { call: true, allow: ['other'] },
      },
    });
    assert.equal(created.status, 201);
    const { script } = await created.json();
    assert.equal(script.timeoutMs, 5_000);
    assert.equal(script.memoryMb, 32);
    assert.equal(script.enabled, false);
    assert.deepEqual(script.permissions, {
      entities: { read: true, write: true },
      history: { read: true },
      vars: { read: true, write: true },
      files: { read: true, write: true, quotaMb: 2 },
      http: { enabled: true, allow: ['example.com', '*.example.org'], methods: ['GET', 'POST'] },
      scripts: { call: true, allow: ['other'] },
    });

    const patched = await fetch(`${api.url}/${script.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Writer 2', code: 'return 2', permissions: { entities: { write: false } } }),
    });
    assert.equal(patched.status, 200);
    const patchedBody = await patched.json();
    assert.equal(patchedBody.script.permissions.entities.write, false);
    assert.equal(patchedBody.script.permissions.entities.read, true);
    assert.equal(patchedBody.script.timeoutMs, 2_000);
    assert.equal(patchedBody.script.memoryMb, 16);

    for (const body of [
      { name: '', code: 'x' },
      { name: 'Bad', code: 'x', permissions: 'nope' },
      { name: 'Bad', code: 'x', permissions: { entities: { write: 'yes' } } },
      { name: 'Bad', code: 'x', timeoutMs: 'fast' },
      { name: 'Bad', code: 'x', memoryMb: 'big' },
    ]) {
      const response = await jsonPost(api.url, body);
      assert.equal(response.status, 400, JSON.stringify(body));
    }

    const clamped = await jsonPost(api.url, { name: 'Clamped', code: 'x', timeoutMs: 999_999, memoryMb: 1_000_000 });
    assert.equal(clamped.status, 201);
    const clampedBody = await clamped.json();
    assert.equal(clampedBody.script.timeoutMs, 30_000);
    assert.equal(clampedBody.script.memoryMb, 64);
  } finally {
    await api.close();
  }
});

test('script API runs ad-hoc code with default or supplied permissions', async () => {
  const api = await startApi();
  try {
    const plain = await jsonPost(`${api.url}/run`, { code: 'return 1', timeoutMs: 500, memoryMb: 12 });
    assert.equal(plain.status, 200);
    const plainBody = await plain.json();
    assert.equal(plainBody.result.ok, true);
    const plainRun = api.runs[0] as { permissions?: unknown; timeoutMs?: number; memoryMb?: number };
    assert.deepEqual(plainRun.permissions, createDefaultScriptPermissions());
    assert.equal(plainRun.timeoutMs, 500);
    assert.equal(plainRun.memoryMb, 12);

    const custom = await jsonPost(`${api.url}/run`, {
      code: 'return 2',
      permissions: { entities: { write: true }, vars: { write: true } },
    });
    assert.equal(custom.status, 200);
    const customRun = api.runs[1] as { permissions?: { entities: { write: boolean }; vars: { write: boolean } } };
    assert.equal(customRun.permissions?.entities.write, true);
    assert.equal(customRun.permissions?.vars.write, true);

    const invalid = await jsonPost(`${api.url}/run`, { code: 'return 3', permissions: { files: { quotaMb: 'lots' } } });
    assert.equal(invalid.status, 400);
    const invalidTimeout = await jsonPost(`${api.url}/run`, { code: 'return 3', timeoutMs: 'soon' });
    assert.equal(invalidTimeout.status, 400);
  } finally {
    await api.close();
  }
});
