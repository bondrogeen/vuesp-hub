import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, rmdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { createDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';

const secretProvider = {
  encrypt: (password: string) => `encrypted:${password}`,
  decrypt: (password: string) => password.replace('encrypted:', ''),
};
const createRepository = (options = {}) => createDeviceRepository({
  databasePath: ':memory:',
  secretProvider,
  ...options,
});

test('persists device records and does not expose credentials in registry responses', async () => {
  const repository = await createRepository();

  const device = repository.create({
    deviceId: 1234,
    firmware: [1, 2, 3],
    ip: '192.0.2.20',
    name: 'Living room',
    password: 'secret',
    username: 'admin',
  });

  assert.equal(device.name, 'Living room');
  assert.equal(device.uuid.length, 36);
  assert.equal(device.protocol, 'vuesp');
  assert.equal(device.kind, 'esp');
  assert.equal(device.port, 80);
  assert.equal(device.deviceId, 1234);
  assert.deepEqual(device.firmware, [1, 2, 3]);
  assert.equal('password' in device, false);
  assert.equal('username' in device, false);
  assert.equal(repository.getById(device.id, { includeCredentials: true })!.password, 'secret');
  assert.equal(repository.getAll().length, 1);
  repository.close();
});

test('persists custom kind and port and updates them', async () => {
  const repository = await createRepository();

  const device = repository.create({
    deviceId: 7,
    kind: 'android',
    port: '8080',
    ip: '192.0.2.24',
    name: 'Android device',
  });
  assert.equal(device.kind, 'android');
  assert.equal(device.port, 8080);

  const updated = repository.update(device.id, { kind: 'esp', port: 8090 })!;
  assert.equal(updated.kind, 'esp');
  assert.equal(updated.port, 8090);
  assert.equal(repository.getById(device.id)!.port, 8090);
  repository.close();
});

test('creates, soft-deletes, restores and purges a device', async () => {
  const repository = await createRepository();

  const device = repository.create({
    deviceId: 42,
    firmware: [1, 0, 0],
    ip: '192.0.2.21',
    name: 'A6',
    password: 'device-secret',
  });

  assert.equal(device.deviceId, 42);
  assert.equal(repository.getById(device.id, { includeCredentials: true })!.password, 'device-secret');
  assert.equal(repository.delete(device.id)!.uuid, device.uuid);
  assert.deepEqual(repository.getAll(), []);
  assert.equal(repository.getAllDeleted().length, 1);
  assert.equal(repository.delete(device.id), null);
  assert.equal(repository.restore(device.id)!.uuid, device.uuid);
  assert.equal(repository.getAll().length, 1);
  assert.equal(repository.delete(device.id)!.uuid, device.uuid);
  assert.equal(repository.purge(device.id)!.uuid, device.uuid);
  assert.deepEqual(repository.getAllDeleted(), []);
  assert.equal(repository.purge(device.id), null);
  repository.close();
});

test('persists registry data across database reopen', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vuesp-device-registry-'));
  const databasePath = join(directory, 'devices.sqlite');
  if (process.platform !== 'win32') chmodSync(directory, 0o755);
  try {
    const first = await createDeviceRepository({ databasePath, secretProvider });
    const added = first.create({ deviceId: 55, ip: '192.0.2.23', name: 'Persistent' });
    if (process.platform !== 'win32') {
      assert.equal(statSync(directory).mode & 0o777, 0o700);
      assert.equal(statSync(databasePath).mode & 0o777, 0o600);
    }
    first.close();

    const second = await createDeviceRepository({ databasePath, secretProvider });
    assert.equal(second.getById(added.id)!.uuid, added.uuid);
    second.close();
  } finally {
    rmSync(databasePath, { force: true });
    rmdirSync(directory);
  }
});

test('rejects an old database table without kind and port columns', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'vuesp-incompatible-registry-'));
  const databasePath = join(directory, 'devices.sqlite');
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT NOT NULL UNIQUE,
      protocol TEXT NOT NULL DEFAULT 'vuesp',
      device_id INTEGER NOT NULL,
      device_key TEXT,
      name TEXT NOT NULL,
      ip TEXT NOT NULL,
      firmware TEXT NOT NULL DEFAULT '[]',
      username TEXT NOT NULL DEFAULT '',
      password TEXT,
      added_at TEXT NOT NULL,
      deleted_at TEXT
    );
  `);
  legacy.close();

  try {
    await assert.rejects(
      createDeviceRepository({ databasePath, secretProvider }),
      /Unsupported device database schema: remove the hub data directory to start from scratch\./,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects invalid addresses and duplicate kind + deviceId registrations', async () => {
  const repository = await createRepository();
  const device = { deviceId: 1, ip: '192.0.2.22', name: 'Test' };

  assert.throws(() => repository.create({ ...device, ip: 'not-an-ip' }), /valid IPv4 or IPv6/);
  const created = repository.create(device);
  assert.equal(created.ip, '192.0.2.22');
  assert.throws(() => repository.create({ ...device, ip: '192.0.2.23' }), error =>
    error instanceof Error &&
    'code' in error &&
    error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
    /A device with this ID is already registered/.test(error.message),
  );

  // The same deviceId on another kind and the same IP on another deviceId are allowed.
  const android = repository.create({ deviceId: 1, kind: 'android', ip: '192.0.2.22', name: 'Android twin' });
  assert.equal(android.kind, 'android');
  const other = repository.create({ deviceId: 2, ip: '192.0.2.22', name: 'Other device' });
  assert.equal(other.deviceId, 2);

  // Vuesp devices may be registered before discovery knows their address.
  const withoutAddress = repository.create({ deviceId: 3, name: 'Address pending' });
  assert.equal(withoutAddress.ip, '');
  assert.equal(withoutAddress.port, 80);
  repository.close();
});

test('updateEndpoint refreshes only the cached address and port', async () => {
  const repository = await createRepository();
  const device = repository.create({ deviceId: 10, ip: '192.0.2.24', name: 'Lamp', port: 80 });

  repository.updateEndpoint(device.id, '192.0.2.25', 8080);
  const updated = repository.getById(device.id)!;
  assert.equal(updated.ip, '192.0.2.25');
  assert.equal(updated.port, 8080);
  assert.equal(updated.name, 'Lamp');
  assert.equal(updated.deviceId, 10);

  assert.equal(repository.delete(device.id)!.id, device.id);
  repository.updateEndpoint(device.id, '192.0.2.26', 80);
  assert.equal(repository.getAllDeleted()[0]?.ip, '192.0.2.25');
  repository.close();
});

test('creates phone records with a raw 32-bit key and without secrets', async () => {
  const repository = await createRepository();

  const phone = repository.create({
    protocol: 'phone',
    deviceId: ' 1001 ',
    ip: '192.0.2.80',
    name: 'Pixel',
    firmware: [1, 2, 3],
    username: 'ignored',
    password: 'ignored',
  });

  assert.equal(phone.protocol, 'phone');
  assert.equal(phone.kind, 'phone');
  assert.equal(phone.port, 8080);
  assert.equal(phone.deviceId, '1001');
  assert.equal(typeof phone.deviceId, 'string');
  assert.equal(phone.name, 'Pixel');
  assert.equal(phone.ip, '192.0.2.80');
  assert.deepEqual(phone.firmware, []);
  assert.equal('password' in phone, false);
  assert.equal('username' in phone, false);

  const withCredentials = repository.getById(phone.id, { includeCredentials: true })!;
  assert.equal(withCredentials.username, '');
  assert.equal(withCredentials.password, '');
  assert.deepEqual(repository.getAll(), [phone]);

  const numeric = repository.create({
    protocol: 'phone',
    deviceId: 1002,
    ip: '192.0.2.81',
    name: 'Second phone',
  });
  assert.equal(numeric.deviceId, '1002');
  repository.close();
});

test('rejects duplicate phone IDs and invalid phone registrations', async () => {
  const repository = await createRepository();
  const phone = repository.create({
    protocol: 'phone',
    deviceId: '1001',
    ip: '192.0.2.82',
    name: 'Phone',
  });

  assert.throws(
    () => repository.create({ protocol: 'phone', deviceId: '1001', ip: '192.0.2.83', name: 'Duplicate' }),
    error =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
      /A phone with this ID is already registered/.test(error.message),
  );

  assert.throws(
    () => repository.create({ protocol: 'phone', deviceId: 1001, ip: '192.0.2.83', name: 'Numeric duplicate' }),
    error =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
      /A phone with this ID is already registered/.test(error.message),
  );

  assert.throws(
    () => repository.create({ protocol: 'other', deviceId: 1, ip: '192.0.2.84', name: 'Bad protocol' }),
    /Device protocol must be vuesp or phone/,
  );

  const invalidIds: unknown[] = [0, '0', -1, 1.5, 0xffffffff, '4294967295', 0x100000000, '4294967296', 'phone:1001', 'abc', ''];
  for (const deviceId of invalidIds) {
    assert.throws(
      () => repository.create({ protocol: 'phone', deviceId, ip: '192.0.2.84', name: 'Bad id' }),
      /Phone device ID must be an unsigned 32-bit integer/,
      `expected phone deviceId ${String(deviceId)} to be rejected`
    );
  }

  assert.equal(repository.getAll().length, 1);
  assert.equal(repository.getById(phone.id)?.deviceId, '1001');
  repository.close();
});

test('accepts phone records with numeric boundary 32-bit IDs', async () => {
  const repository = await createRepository();
  const phone = repository.create({
    protocol: 'phone',
    deviceId: 0xfffffffe,
    ip: '192.0.2.87',
    name: 'Max',
  });
  assert.equal(phone.deviceId, '4294967294');

  const second = repository.create({
    protocol: 'phone',
    deviceId: '1',
    ip: '192.0.2.88',
    name: 'Min',
  });
  assert.equal(second.deviceId, '1');

  for (const deviceId of [0xffffffff, '4294967295', 0, '0']) {
    assert.throws(
      () => repository.create({ protocol: 'phone', deviceId, ip: '192.0.2.89', name: 'Boundary' }),
      /Phone device ID must be an unsigned 32-bit integer/,
      `expected phone deviceId ${String(deviceId)} to be rejected`
    );
  }
  repository.close();
});

test('updates and restores a phone record', async () => {
  const repository = await createRepository();
  const phone = repository.create({
    protocol: 'phone',
    deviceId: '5555',
    ip: '192.0.2.85',
    name: 'Before',
  });

  const updated = repository.update(phone.id, { name: 'After', ip: '192.0.2.86' })!;
  assert.equal(updated.protocol, 'phone');
  assert.equal(updated.deviceId, '5555');
  assert.equal(updated.name, 'After');
  assert.equal(updated.ip, '192.0.2.86');

  assert.equal(repository.delete(phone.id)?.uuid, phone.uuid);
  assert.equal(repository.getById(phone.id), null);
  assert.equal(repository.getAllDeleted()[0]?.deviceId, '5555');

  const restored = repository.restore(phone.id)!;
  assert.equal(restored.protocol, 'phone');
  assert.equal(restored.deviceId, '5555');
  assert.equal(restored.name, 'After');
  assert.equal(restored.ip, '192.0.2.86');
  assert.deepEqual(repository.getAll().map(item => item.deviceId), ['5555']);
  repository.close();
});

test('updates device details without decrypting an unchanged password', async () => {
  let decryptCalls = 0;
  const repository = await createRepository({
    secretProvider: {
      encrypt: (value: string) => `encrypted:${value}`,
      decrypt: (value: string) => {
        decryptCalls += 1;
        return value.replace('encrypted:', '');
      },
    },
  });
  const device = repository.create({
    deviceId: 1,
    ip: '192.0.2.28',
    name: 'Before',
    password: 'secret',
  });

  repository.update(device.id, { name: 'After' });
  assert.equal(decryptCalls, 0);
  assert.equal(repository.getById(device.id, { includeCredentials: true })!.password, 'secret');
  assert.equal(decryptCalls, 1);
  repository.close();
});

test('soft delete hides a device, frees its identity and can be restored', async () => {
  const repository = await createRepository({});
  const device = repository.create({ deviceId: 1, ip: '192.0.2.30', name: 'Trash me' });

  repository.delete(device.id);
  assert.deepEqual(repository.getAll(), []);
  assert.equal(repository.getById(device.id), null);
  assert.equal(repository.getAllDeleted()[0]?.name, 'Trash me');

  // A deleted identity is reusable while the old record stays in the trash.
  const replacement = repository.create({ deviceId: 1, ip: '192.0.2.31', name: 'Replacement' });
  assert.throws(() => repository.restore(device.id), /already registered/);
  assert.throws(
    () => repository.restore(device.id),
    error =>
      error instanceof Error &&
      'code' in error &&
      error.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
      /A device with this ID is already registered/.test(error.message),
  );

  repository.delete(replacement.id);
  assert.equal(repository.restore(device.id)!.name, 'Trash me');
  assert.deepEqual(repository.getAll().map(item => item.name), ['Trash me']);
  assert.equal(repository.getAllDeleted()[0]?.name, 'Replacement');
  repository.close();
});
