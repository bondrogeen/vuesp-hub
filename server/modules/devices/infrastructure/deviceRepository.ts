import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { isIP } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import {
  parseDeviceCreateInput,
  parseDeviceUpdateInput,
  type IDeviceConnectionRecord,
  type IDeviceRecord,
  type TDeviceKind,
  type TDeviceProtocol,
} from '@root/shared/device.ts';
import type { ISecretProvider } from '@shared/secrets/secretProvider.ts';
import { errorMessage } from '@root/shared/errors.ts';

type SqliteInputValue = null | number | bigint | string | NodeJS.ArrayBufferView;
type SqliteOutputValue = null | number | bigint | string | NodeJS.NonSharedUint8Array;

const parseFirmware = (value: string): number[] => {
  try {
    const firmware = JSON.parse(value);
    return Array.isArray(firmware) &&
      firmware.length <= 3 &&
      firmware.every(part => Number.isInteger(part) && part >= 0 && part <= 255)
      ? firmware
      : [];
  } catch {
    return [];
  }
};

const parseKind = (value: SqliteOutputValue, protocol: TDeviceProtocol): TDeviceKind => {
  if (value === 'esp' || value === 'android' || value === 'phone') return value;
  return protocol === 'phone' ? 'phone' : 'esp';
};

const toDevice = (
  row: Record<string, SqliteOutputValue>,
): IDeviceRecord => {
  const protocol: TDeviceProtocol = row.protocol === 'phone' ? 'phone' : 'vuesp';
  return {
    id: Number(row.id),
    uuid: String(row.uuid),
    protocol,
    kind: parseKind(row.kind, protocol),
    port: Number(row.port) || (protocol === 'phone' ? 8080 : 80),
    deviceId: protocol === 'phone' ? String(row.device_key ?? '') : Number(row.device_id),
    name: String(row.name),
    ip: String(row.ip),
    firmware: parseFirmware(String(row.firmware)),
    addedAt: String(row.added_at),
  };
};

export interface IDeviceRepository {
  getAll(): IDeviceRecord[];
  getAll(options: { includeCredentials: true }): IDeviceConnectionRecord[];
  getById(id: number | string): IDeviceRecord | null;
  getById(id: number | string, options: { includeCredentials: true }): IDeviceConnectionRecord | null;
  create(input: unknown): IDeviceRecord;
  update(id: number | string, input: unknown): IDeviceRecord | null;
  /** Refreshes the cached endpoint learned from UDP discovery. */
  updateEndpoint(id: number, ip: string, port: number): void;
  /** Soft delete: the record stays in the database and can be restored. */
  delete(id: number | string): IDeviceRecord | null;
  restore(id: number | string): IDeviceRecord | null;
  /** Hard delete: removes the record and its credentials permanently. */
  purge(id: number | string): IDeviceRecord | null;
  getAllDeleted(): IDeviceRecord[];
  close(): void;
}

export const createDeviceRepository = async ({
  databasePath,
  secretProvider,
}: {
  databasePath: string;
  secretProvider: ISecretProvider;
}): Promise<IDeviceRepository> => {
  if (!databasePath) throw new TypeError('databasePath is required');
  if (
    typeof secretProvider?.encrypt !== 'function' ||
    typeof secretProvider?.decrypt !== 'function'
  ) {
    throw new TypeError('A secret provider with encrypt and decrypt methods is required');
  }

  if (databasePath !== ':memory:') {
    const databaseDirectory = dirname(databasePath);
    mkdirSync(databaseDirectory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') chmodSync(databaseDirectory, 0o700);
  }
  const database = new DatabaseSync(databasePath);
  if (databasePath !== ':memory:' && process.platform !== 'win32') chmodSync(databasePath, 0o600);

  const rows = (sql: string, params: SqliteInputValue[] = []) => database.prepare(sql).all(...params);
  const run = (sql: string, params: SqliteInputValue[] = []) => database.prepare(sql).run(...params).lastInsertRowid;

  database.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uuid TEXT NOT NULL UNIQUE,
      protocol TEXT NOT NULL DEFAULT 'vuesp',
      device_id INTEGER NOT NULL,
      device_key TEXT,
      kind TEXT NOT NULL DEFAULT 'esp',
      port INTEGER NOT NULL DEFAULT 80,
      name TEXT NOT NULL,
      ip TEXT NOT NULL,
      firmware TEXT NOT NULL DEFAULT '[]',
      username TEXT NOT NULL DEFAULT '',
      password TEXT,
      added_at TEXT NOT NULL,
      deleted_at TEXT
    );
  `);

  const columns = new Set(rows('PRAGMA table_info(devices)').map(row => String(row.name)));
  const requiredColumns = ['protocol', 'device_key', 'kind', 'port'];
  if (requiredColumns.some(column => !columns.has(column))) {
    database.close();
    throw new Error('Unsupported device database schema: remove the hub data directory to start from scratch.');
  }

  database.exec(`
    DROP INDEX IF EXISTS devices_vuesp_ip_active;
    CREATE UNIQUE INDEX IF NOT EXISTS devices_vuesp_kind_device_active
      ON devices(kind, device_id) WHERE protocol = 'vuesp' AND deleted_at IS NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS devices_phone_key_active
      ON devices(device_key) WHERE protocol = 'phone' AND deleted_at IS NULL;
  `);

  const withCredentials = (row: Record<string, SqliteOutputValue>): IDeviceConnectionRecord => {
    let password = '';

    if (row.password) {
      try {
        password = secretProvider.decrypt(String(row.password));
      } catch (error) {
        // A credential encrypted by another OS keyring/profile must not prevent
        // the whole hub from starting. The device will simply require the user
        // to enter its password again.
        const message = errorMessage(error);
        console.warn(`Could not decrypt credentials for device ${String(row.id)}: ${message}`);
      }
    }

    return {
      ...toDevice(row),
      username: String(row.username),
      password,
    };
  };

  function getAll(): IDeviceRecord[];
  function getAll(options: { includeCredentials: true }): IDeviceConnectionRecord[];
  function getAll(options?: { includeCredentials?: boolean }): IDeviceRecord[] | IDeviceConnectionRecord[] {
    const records = rows('SELECT * FROM devices WHERE deleted_at IS NULL ORDER BY added_at, id');
    return options?.includeCredentials
      ? records.map(withCredentials)
      : records.map(toDevice);
  }

  function getById(id: number | string): IDeviceRecord | null;
  function getById(id: number | string, options: { includeCredentials: true }): IDeviceConnectionRecord | null;
  function getById(id: number | string, options?: { includeCredentials?: boolean }): IDeviceRecord | IDeviceConnectionRecord | null {
    const row = rows('SELECT * FROM devices WHERE id = ? AND deleted_at IS NULL', [Number(id)])[0];
    if (!row) return null;
    return options?.includeCredentials ? withCredentials(row) : toDevice(row);
  }

  const validateNameAndAddress = (name: string, ip: string, requireAddress: boolean) => {
    if (requireAddress ? !ip || isIP(ip) === 0 : ip !== '' && isIP(ip) === 0) {
      throw new TypeError('A valid IPv4 or IPv6 address is required');
    }
    if (!name || name.length > 64) throw new TypeError('Name must contain 1 to 64 characters');
    return { name, ip };
  };
  const duplicateError = (message: string) =>
    Object.assign(new Error(message), { code: 'SQLITE_CONSTRAINT_UNIQUE' });
  const assertUniqueDevice = (kind: TDeviceKind, deviceId: number, id: number | string = 0) => {
    const duplicate = rows(
      "SELECT id FROM devices WHERE protocol = 'vuesp' AND kind = ? AND device_id = ? AND id != ? AND deleted_at IS NULL",
      [kind, deviceId, Number(id) || 0],
    )[0];
    if (!duplicate) return;
    throw duplicateError('A device with this ID is already registered');
  };
  const assertUniquePhoneKey = (deviceKey: string, id: number | string = 0) => {
    const duplicate = rows(
      "SELECT id FROM devices WHERE protocol = 'phone' AND device_key = ? AND id != ? AND deleted_at IS NULL",
      [deviceKey, Number(id) || 0],
    )[0];
    if (!duplicate) return;
    throw duplicateError('A phone with this ID is already registered');
  };

  return {
    getAll,
    getById,

    create(input) {
      const parsed = parseDeviceCreateInput(input);
      const protocol = parsed.protocol ?? 'vuesp';
      const { name, ip } = validateNameAndAddress(parsed.name, parsed.ip ?? '', protocol === 'phone');

      if (protocol === 'phone') {
        const deviceKey = String(parsed.deviceId);
        assertUniquePhoneKey(deviceKey);
        const result = run(`
          INSERT INTO devices (uuid, protocol, device_id, device_key, kind, port, name, ip, firmware, username, password, added_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          randomUUID(),
          'phone',
          0,
          deviceKey,
          parsed.kind ?? 'phone',
          parsed.port ?? 8080,
          name,
          ip,
          '[]',
          '',
          null,
          new Date().toISOString(),
        ]);
        const device = getById(Number(result));
        if (!device) throw new Error('Created device could not be read back');
        return device;
      }

      assertUniqueDevice(parsed.kind ?? 'esp', Number(parsed.deviceId));
      const result = run(`
        INSERT INTO devices (uuid, protocol, device_id, kind, port, name, ip, firmware, username, password, added_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        randomUUID(),
        'vuesp',
        Number(parsed.deviceId),
        parsed.kind ?? 'esp',
        parsed.port ?? 80,
        name,
        ip,
        JSON.stringify(parsed.firmware ?? []),
        parsed.username ?? '',
        parsed.password ? secretProvider.encrypt(parsed.password) : null,
        new Date().toISOString(),
      ]);
      const device = getById(Number(result));
      if (!device) throw new Error('Created device could not be read back');
      return device;
    },

    update(id, input) {
      const currentRow = rows('SELECT * FROM devices WHERE id = ?', [Number(id)])[0];
      if (!currentRow) return null;
      const current = { ...toDevice(currentRow), username: String(currentRow.username) };
      const parsed = parseDeviceUpdateInput(input);
      const updated = { ...current, ...parsed };
      const { name, ip } = validateNameAndAddress(updated.name, updated.ip, current.protocol === 'phone');

      if (current.protocol === 'phone') {
        run(
          'UPDATE devices SET name = ?, ip = ?, kind = ?, port = ? WHERE id = ?',
          [name, ip, 'phone', updated.port, Number(id)],
        );
        return getById(id);
      }

      if (parsed.kind !== undefined && parsed.kind !== current.kind) {
        assertUniqueDevice(parsed.kind, Number(current.deviceId), id);
      }
      if (Object.hasOwn(parsed, 'password')) {
        const password = parsed.password ? secretProvider.encrypt(parsed.password) : null;
        run(`
          UPDATE devices
          SET name = ?, ip = ?, kind = ?, port = ?, username = ?, password = ?
          WHERE id = ?
        `, [name, ip, updated.kind, updated.port, updated.username, password, Number(id)]);
      } else {
        run(`
          UPDATE devices
          SET name = ?, ip = ?, kind = ?, port = ?, username = ?
          WHERE id = ?
        `, [name, ip, updated.kind, updated.port, updated.username, Number(id)]);
      }
      return getById(id);
    },

    updateEndpoint(id, ip, port) {
      run(
        'UPDATE devices SET ip = ?, port = ? WHERE id = ? AND deleted_at IS NULL',
        [ip, Number(port), Number(id)],
      );
    },

    delete(id) {
      const device = getById(id);
      if (!device) return null;
      run('UPDATE devices SET deleted_at = ? WHERE id = ?', [new Date().toISOString(), Number(id)]);
      return device;
    },

    restore(id) {
      const row = rows('SELECT * FROM devices WHERE id = ? AND deleted_at IS NOT NULL', [Number(id)])[0];
      if (!row) return null;
      const device = toDevice(row);
      if (device.protocol === 'phone') {
        assertUniquePhoneKey(String(device.deviceId), device.id);
      } else {
        assertUniqueDevice(device.kind, Number(device.deviceId), device.id);
      }
      run('UPDATE devices SET deleted_at = NULL WHERE id = ?', [device.id]);
      return device;
    },

    purge(id) {
      const row = rows('SELECT * FROM devices WHERE id = ? AND deleted_at IS NOT NULL', [Number(id)])[0];
      if (!row) return null;
      const device = toDevice(row);
      run('DELETE FROM devices WHERE id = ?', [device.id]);
      return device;
    },

    getAllDeleted() {
      return rows('SELECT * FROM devices WHERE deleted_at IS NOT NULL ORDER BY added_at, id').map(toDevice);
    },

    close() {
      database.close();
    },
  };
};
