import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { DeviceRuntime } from '@core/application/deviceRuntime.ts';
import { server } from '@server/app/server.ts';
import type { IDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';
import type { IStoreEntity, IStoreModel, TStoreModelFactory } from '@shared/stores/types.ts';

test('creates the server runtime from injected platform adapters', () => {
  const runtime = server({
    deviceRuntime: new DeviceRuntime({
      loadDevices: async () => [],
      createConnections: () => {
        throw new Error('The manager should not be created by the HTTP adapter');
      },
    }),
    getDeviceModel: async () => {
      throw new Error('The model should not be loaded during composition');
    },
    storeModel: () => {
      throw new Error('The store should not be loaded during composition');
    },
    serialSettingsStore: {
      get: () => undefined,
      set: () => {},
    },
  });

  assert.equal(typeof runtime.createExpress, 'function');
  assert.equal(typeof runtime.closeExpress, 'function');
});

const createMemoryStoreModel = (): TStoreModelFactory => {
  const sections = new Map<string, IStoreEntity[]>();
  return (key: string): IStoreModel => ({
    async getAll() {
      return [...(sections.get(key) ?? [])];
    },
    async getById(id) {
      return (sections.get(key) ?? []).find(item => item.id === id);
    },
    async create(data) {
      const items = sections.get(key) ?? [];
      sections.set(key, items);
      const item = { ...data, id: items.length ? Math.max(...items.map(entry => entry.id)) + 1 : 1 } as IStoreEntity;
      items.push(item);
      return item;
    },
    async update(id, data) {
      const items = sections.get(key) ?? [];
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return null;
      items[index] = { ...items[index], ...data };
      return items[index];
    },
    async delete(id) {
      const items = sections.get(key) ?? [];
      const index = items.findIndex(item => item.id === id);
      if (index < 0) return undefined;
      return items.splice(index, 1)[0];
    },
  });
};

const reservePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = address && typeof address === 'object' ? address.port : 0;
      probe.close(error => (error ? reject(error) : resolve(port)));
    });
  });

test('returns 400 for malformed JSON request bodies', async () => {
  const port = await reservePort();
  const runtime = server({
    port,
    host: '127.0.0.1',
    deviceRuntime: new DeviceRuntime({
      loadDevices: async () => [],
      createConnections: () => {
        throw new Error('Device connections are not used in this test');
      },
    }),
    getDeviceModel: async () => ({}) as unknown as IDeviceRepository,
    storeModel: createMemoryStoreModel(),
    serialSettingsStore: {
      get: () => undefined,
      set: () => {},
    },
  });

  try {
    await runtime.createExpress();
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/user/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"broken"',
    });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Invalid JSON' });
  } finally {
    await runtime.closeExpress();
  }
});

test('serves the dashboard preview page at /display/preview/', async () => {
  const staticDirectory = await mkdtemp(path.join(tmpdir(), 'vuesp-hub-static-'));
  const port = await reservePort();
  const runtime = server({
    staticDirectory,
    port,
    host: '127.0.0.1',
    deviceRuntime: new DeviceRuntime({
      loadDevices: async () => [],
      createConnections: () => {
        throw new Error('Device connections are not used in this test');
      },
    }),
    getDeviceModel: async () => ({}) as unknown as IDeviceRepository,
    storeModel: createMemoryStoreModel(),
    serialSettingsStore: {
      get: () => undefined,
      set: () => {},
    },
  });

  try {
    await mkdir(path.join(staticDirectory, 'display'), { recursive: true });
    await writeFile(path.join(staticDirectory, 'display', 'preview.html'), '<html><body>preview page</body></html>');
    await writeFile(path.join(staticDirectory, 'display', 'index.html'), '<html><body>display page</body></html>');
    await writeFile(path.join(staticDirectory, 'index.html'), '<html><body>hub page</body></html>');

    await runtime.createExpress();

    const preview = await fetch(`http://127.0.0.1:${port}/display/preview/`);
    assert.equal(preview.status, 200);
    assert.match(await preview.text(), /preview page/);

    const display = await fetch(`http://127.0.0.1:${port}/display/raw-1/`);
    assert.equal(display.status, 200);
    assert.match(await display.text(), /display page/);
  } finally {
    await runtime.closeExpress();
    await rm(staticDirectory, { recursive: true, force: true });
  }
});

test('caches hashed assets, revalidates html and returns 404 for missing asset files', async () => {
  const staticDirectory = await mkdtemp(path.join(tmpdir(), 'vuesp-hub-static-'));
  const port = await reservePort();
  const runtime = server({
    staticDirectory,
    port,
    host: '127.0.0.1',
    deviceRuntime: new DeviceRuntime({
      loadDevices: async () => [],
      createConnections: () => {
        throw new Error('Device connections are not used in this test');
      },
    }),
    getDeviceModel: async () => ({}) as unknown as IDeviceRepository,
    storeModel: createMemoryStoreModel(),
    serialSettingsStore: {
      get: () => undefined,
      set: () => {},
    },
  });

  try {
    await mkdir(path.join(staticDirectory, 'assets'), { recursive: true });
    await mkdir(path.join(staticDirectory, 'display'), { recursive: true });
    await writeFile(path.join(staticDirectory, 'assets', 'panels-abc123.js'), 'console.log("panels");');
    await writeFile(path.join(staticDirectory, 'index.html'), '<html><body>hub page</body></html>');
    await writeFile(path.join(staticDirectory, 'display', 'index.html'), '<html><body>display page</body></html>');

    await runtime.createExpress();

    const root = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /hub page/);
    assert.equal(root.headers.get('cache-control'), 'no-cache');

    const asset = await fetch(`http://127.0.0.1:${port}/assets/panels-abc123.js`);
    assert.equal(asset.status, 200);
    assert.equal(asset.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(asset.headers.get('content-type') ?? '', /javascript/);

    const spa = await fetch(`http://127.0.0.1:${port}/dashboard/`);
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /hub page/);
    assert.equal(spa.headers.get('cache-control'), 'no-cache');

    const moduleSpa = await fetch(`http://127.0.0.1:${port}/modules/vuesp-hub.hello/`);
    assert.equal(moduleSpa.status, 200);
    assert.match(await moduleSpa.text(), /hub page/);

    const missingAsset = await fetch(`http://127.0.0.1:${port}/assets/panels-old.js`);
    assert.equal(missingAsset.status, 404);
    assert.doesNotMatch(missingAsset.headers.get('content-type') ?? '', /text\/html/);
    assert.doesNotMatch(await missingAsset.text(), /hub page/);

    const missingFile = await fetch(`http://127.0.0.1:${port}/missing.png`);
    assert.equal(missingFile.status, 404);
    assert.doesNotMatch(missingFile.headers.get('content-type') ?? '', /text\/html/);

    const display = await fetch(`http://127.0.0.1:${port}/display/raw-1/`);
    assert.equal(display.status, 200);
    assert.match(await display.text(), /display page/);
    assert.equal(display.headers.get('cache-control'), 'no-cache');

    const missingDisplayAsset = await fetch(`http://127.0.0.1:${port}/display/missing.js`);
    assert.equal(missingDisplayAsset.status, 404);
    assert.doesNotMatch(missingDisplayAsset.headers.get('content-type') ?? '', /text\/html/);

    const missingModuleAsset = await fetch(`http://127.0.0.1:${port}/modules/video/cameras/web/missing.js`);
    assert.equal(missingModuleAsset.status, 404);
    assert.doesNotMatch(missingModuleAsset.headers.get('content-type') ?? '', /text\/html/);
  } finally {
    await runtime.closeExpress();
    await rm(staticDirectory, { recursive: true, force: true });
  }
});
