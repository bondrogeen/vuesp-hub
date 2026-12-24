import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import { createVuespRouter } from '@server/modules/devices/api/vuespRoutes.ts';
import { createDeviceRepository, type IDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';
import type { ISecretProvider } from '@shared/secrets/secretProvider.ts';

const secretProvider: ISecretProvider = {
  encrypt: value => `encrypted:${value}`,
  decrypt: value => value.replace('encrypted:', ''),
};

const startApi = async (getModel: () => Promise<IDeviceRepository>) => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/device', createVuespRouter(getModel));
  const server = createServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/device`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
  };
};

test('device API preserves resource response shapes and returns stable validation errors', async () => {
  const repository = await createDeviceRepository({ databasePath: ':memory:', secretProvider });
  const api = await startApi(async () => repository);
  try {
    const invalid = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: 1, ip: 'not-an-ip', name: 'Invalid' }),
    });
    assert.equal(invalid.status, 400);
    assert.deepEqual(await invalid.json(), { error: 'A valid IPv4 or IPv6 address is required' });

    const body = {
      deviceId: 123,
      ip: '192.0.2.41',
      name: 'Desk',
      username: 'admin',
      password: 'secret',
    };
    const created = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(created.status, 201);
    const record = await created.json();
    assert.equal(record.name, body.name);
    assert.equal(record.protocol, 'vuesp');
    assert.equal(record.kind, 'esp');
    assert.equal(record.port, 80);
    assert.equal(record.deviceId, 123);
    assert.equal('password' in record, false);
    assert.equal('username' in record, false);

    const duplicate = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ip: '192.0.2.49' }),
    });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), {
      error: 'A device with this ID is already registered',
    });

    const withoutAddress = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: 124, name: 'Pending address' }),
    });
    assert.equal(withoutAddress.status, 201);
    const pendingRecord = await withoutAddress.json();
    assert.equal(pendingRecord.ip, '');
    assert.equal(pendingRecord.port, 80);
    assert.equal(pendingRecord.kind, 'esp');

    const android = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: 125, kind: 'android', name: 'Pending android' }),
    });
    assert.equal(android.status, 201);
    const androidRecord = await android.json();
    assert.equal(androidRecord.ip, '');
    assert.equal(androidRecord.port, 8080);
    assert.equal(androidRecord.kind, 'android');
  } finally {
    await api.close();
    repository.close();
  }
});

test('device API creates a phone record and reports duplicate phone IDs as conflicts', async () => {
  const repository = await createDeviceRepository({ databasePath: ':memory:', secretProvider });
  const api = await startApi(async () => repository);
  try {
    const body = {
      protocol: 'phone',
      deviceId: 1001,
      ip: '192.0.2.42',
      name: 'Pixel',
    };
    const created = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    assert.equal(created.status, 201);
    const record = await created.json();
    assert.equal(record.protocol, 'phone');
    assert.equal(record.kind, 'phone');
    assert.equal(record.port, 8080);
    assert.equal(record.deviceId, '1001');
    assert.equal(record.ip, '192.0.2.42');
    assert.equal(record.name, 'Pixel');
    assert.deepEqual(record.firmware, []);
    assert.equal('password' in record, false);
    assert.equal('username' in record, false);

    const duplicate = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, deviceId: '1001', ip: '192.0.2.43' }),
    });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), {
      error: 'A phone with this ID is already registered',
    });

    const max = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ protocol: 'phone', deviceId: 0xfffffffe, ip: '192.0.2.45', name: 'Max' }),
    });
    assert.equal(max.status, 201);
    assert.equal((await max.json()).deviceId, '4294967294');

    for (const deviceId of [0, 0xffffffff, '4294967295', 'phone:1001', 'abc', 0x100000000]) {
      const invalid = await fetch(api.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ protocol: 'phone', deviceId, ip: '192.0.2.44', name: 'Invalid' }),
      });
      assert.equal(invalid.status, 400, `expected 400 for phone deviceId ${String(deviceId)}`);
      assert.deepEqual(await invalid.json(), {
        error: 'Phone device ID must be an unsigned 32-bit integer',
      });
    }
  } finally {
    await api.close();
    repository.close();
  }
});

test('device API creates a discovered android device with its announce port', async () => {
  const repository = await createDeviceRepository({ databasePath: ':memory:', secretProvider });
  const api = await startApi(async () => repository);
  try {
    const created = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId: 77,
        kind: 'android',
        port: 8080,
        ip: '192.0.2.46',
        name: 'Android device',
      }),
    });
    assert.equal(created.status, 201);
    const record = await created.json();
    assert.equal(record.kind, 'android');
    assert.equal(record.port, 8080);
    assert.equal(record.protocol, 'vuesp');

    const invalidPort = await fetch(api.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: 78, port: 0, ip: '192.0.2.47', name: 'Bad port' }),
    });
    assert.equal(invalidPort.status, 400);
    assert.deepEqual(await invalidPort.json(), {
      error: 'Port must be an integer between 1 and 65535',
    });
  } finally {
    await api.close();
    repository.close();
  }
});

test('device API rejects malformed record IDs with the shared validation error shape', async () => {
  const repository = await createDeviceRepository({ databasePath: ':memory:', secretProvider });
  const api = await startApi(async () => repository);
  try {
    const response = await fetch(`${api.url}/not-an-id`);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: 'Device ID must be a positive integer' });
  } finally {
    await api.close();
    repository.close();
  }
});

test('device API hides internal failures and returns the shared error response shape', async () => {
  const repository = await createDeviceRepository({ databasePath: ':memory:', secretProvider });
  const failingRepository: IDeviceRepository = new Proxy(repository, {
    get(target, property, receiver) {
      if (property === 'getAll') {
        return () => {
          throw new Error('private database details');
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
  const api = await startApi(async () => failingRepository);
  const originalError = console.error;
  const loggedErrors: unknown[][] = [];
  console.error = (...args: unknown[]) => loggedErrors.push(args);
  try {
    const response = await fetch(api.url);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'Internal server error' });
    assert.equal(loggedErrors.length, 1);
    assert.match(String(loggedErrors[0][1]), /private database details/);
  } finally {
    console.error = originalError;
    await api.close();
    repository.close();
  }
});
