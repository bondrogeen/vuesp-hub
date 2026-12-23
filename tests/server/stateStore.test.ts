import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { STATE_SCHEMA_VERSION, type IStateSnapshot } from '@core/application/stateStore.ts';
import { SqliteStateStore } from '@server/shared/storage/sqliteStateStore.ts';

const snapshot = (): IStateSnapshot => ({
  schemaVersion: STATE_SCHEMA_VERSION,
  savedAt: 100,
  devices: [{
    deviceId: 'uuid-1',
    legacyId: 7,
    source: 'vuesp',
    name: 'BMS',
    ip: '192.0.2.1',
    online: true,
    lastSeen: 99,
    entities: [{
      id: 'uuid-1/device.temp',
      deviceId: 'uuid-1',
      key: 'device.temp',
      name: 'Temperature',
      type: 'info',
      entityType: 'sensor',
      available: false,
      get: { value: 21.5, display: '21.5 °C', status: 'live', updatedAt: 90, lastChanged: 90 },
    }],
  }],
});

test('SQLite state store persists and restores a snapshot', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vuesp-state-'));
  const file = path.join(dir, 'state.sqlite');
  const store = new SqliteStateStore(file);
  await store.save(snapshot());
  assert.equal((await store.health()).ok, true);
  await store.close();

  const reopened = new SqliteStateStore(file);
  const loaded = await reopened.load();
  assert.equal(loaded.schemaVersion, STATE_SCHEMA_VERSION);
  assert.equal(loaded.devices[0]?.legacyId, 7);
  assert.equal(loaded.devices[0]?.source, 'vuesp');
  assert.equal(loaded.devices[0]?.entities[0]?.get?.value, 21.5);
  assert.equal(JSON.parse(await reopened.exportJson()).devices.length, 1);
  const imported = new SqliteStateStore(':memory:');
  await imported.importJson(JSON.stringify(snapshot()));
  assert.equal((await imported.load()).devices[0]?.source, 'vuesp');
  assert.equal((await imported.load()).devices[0]?.entities[0]?.key, 'device.temp');
  await imported.close();
  await reopened.close();
  rmSync(dir, { recursive: true, force: true });
});

test('adds the source column to an existing state database and preserves rows', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'vuesp-state-migrate-'));
  const file = path.join(dir, 'state.sqlite');
  const database = new DatabaseSync(file);
  database.exec(`
    CREATE TABLE state_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE state_devices (
      device_id TEXT PRIMARY KEY,
      legacy_id INTEGER,
      name TEXT NOT NULL,
      ip TEXT NOT NULL,
      online INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );
    CREATE TABLE state_entities (
      device_id TEXT NOT NULL,
      entity_key TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (device_id, entity_key)
    );
    INSERT INTO state_meta (key, value) VALUES ('schema_version', '1');
    INSERT INTO state_meta (key, value) VALUES ('saved_at', '50');
    INSERT INTO state_devices (device_id, legacy_id, name, ip, online, last_seen)
    VALUES ('old-device', 7, 'Old', '192.0.2.10', 1, 40);
  `);
  database.close();

  const store = new SqliteStateStore(file);
  try {
    const loaded = await store.load();
    assert.equal(loaded.devices.length, 1);
    assert.equal(loaded.devices[0]?.deviceId, 'old-device');
    assert.equal(loaded.devices[0]?.legacyId, 7);
    assert.equal(loaded.devices[0]?.source, undefined);

    await store.save({
      ...loaded,
      devices: [{ ...loaded.devices[0]!, source: 'adapter:phone' }],
    });
  } finally {
    await store.close();
  }

  const reopened = new SqliteStateStore(file);
  try {
    const restored = await reopened.load();
    assert.equal(restored.devices[0]?.source, 'adapter:phone');
    assert.equal(restored.devices[0]?.name, 'Old');
  } finally {
    await reopened.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ObjectRegistry restores snapshot as stale and offline', () => {
  const registry = new ObjectRegistry();
  registry.restore(snapshot());
  const device = registry.getDevice('uuid-1');
  assert.equal(device?.online, false);
  assert.equal(device?.source, 'vuesp');
  assert.equal(registry.getEntity('uuid-1', 'device.temp')?.get?.status, 'stale');
  assert.equal(registry.getEntity('uuid-1', 'device.temp')?.get?.value, 21.5);
});
