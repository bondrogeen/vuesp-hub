import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { test } from 'node:test';

import Core from '@core/core.ts';
import type { AuditLog, IAuditEntry } from '@server/modules/audit/application/auditLog.ts';
import type { BackupService, IBackupManifest } from '@server/modules/backup/application/backupService.ts';
import { createSystemRouter } from '@server/modules/system/api/systemRoutes.ts';

interface IStartApiOptions {
  backup?: BackupService;
  audit?: AuditLog;
}

const startApi = async (core: Core, options: IStartApiOptions = {}) => {
  const app = express();
  app.use('/api/v1/system', createSystemRouter(core, options.backup, options.audit));
  const server = createServer(app);

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/system`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve());
    }),
  };
};

test('system API exposes health, metrics and bounded logs', async () => {
  const core = new Core({ modules: [], config: { maxLogEntries: 5 } });
  await core.init();
  core.log('system test message', 'warn', 'test');
  const api = await startApi(core);

  try {
    const health = await fetch(`${api.url}/health`);
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.status, 'ready');
    assert.equal(typeof healthBody.startedAt, 'number');

    const metrics = await fetch(`${api.url}/metrics`);
    assert.equal(metrics.status, 200);
    const metricsBody = await metrics.json();
    assert.ok(metricsBody.logsWritten >= 1);
    assert.equal(typeof metricsBody.eventLoopDelayMs?.p95, 'number');

    const logs = await fetch(`${api.url}/logs?level=warn&limit=1`);
    assert.equal(logs.status, 200);
    const logsBody = await logs.json();
    assert.equal(logsBody.total, 1);
    assert.equal(logsBody.items[0]?.message, 'system test message');
    assert.equal(logsBody.items[0]?.context, 'test');
  } finally {
    await api.close();
    await core.shutdown();
  }
});

const backupManifest: IBackupManifest = {
  schemaVersion: 1,
  appVersion: '2.0.3',
  createdAt: 1,
  files: { 'store.json': { size: 2, sha256: 'hash' } },
  encrypted: false,
};

const createBackupStub = (
  dataDirectory: string,
  restore: (archivePath: string) => Promise<IBackupManifest>,
) => ({
  dataDirectory,
  encrypts: false,
  restore,
} as unknown as BackupService);

const createAuditStub = () => {
  const entries: Array<Omit<IAuditEntry, 'at'> & { at?: number }> = [];
  const audit = {
    record: async (entry: Omit<IAuditEntry, 'at'> & { at?: number }) => {
      entries.push(entry);
    },
  } as unknown as AuditLog;
  return { audit, entries };
};

test('system API restores a backup, records audit and requires restart', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vuesp-system-restore-'));
  const dataDirectory = path.join(root, 'data');
  const backupsDirectory = path.join(dataDirectory, 'backups');
  const name = 'backup-2026-11-19T20-15-00-000Z.tgz';
  const archivePath = path.join(backupsDirectory, name);
  await mkdir(backupsDirectory, { recursive: true });
  await writeFile(archivePath, 'archive-content');
  const restoredPaths: string[] = [];
  const backup = createBackupStub(dataDirectory, async (file) => {
    restoredPaths.push(file);
    return backupManifest;
  });
  const { audit, entries } = createAuditStub();
  const core = new Core({ modules: [] });
  await core.init();
  const api = await startApi(core, { backup, audit });

  try {
    const response = await fetch(`${api.url}/backups/${name}/restore`, { method: 'POST' });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body, { ok: true, manifest: backupManifest, restartRequired: true });
    assert.deepEqual(restoredPaths, [archivePath]);
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.action, 'system.restore');
    assert.equal(entries[0]?.target, name);
    assert.equal(entries[0]?.result, 'ok');
    assert.deepEqual(entries[0]?.details, { appVersion: '2.0.3', files: 1 });
  } finally {
    await api.close();
    await core.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('system API returns 404 when the restore backup is missing', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vuesp-system-restore-missing-'));
  const dataDirectory = path.join(root, 'data');
  await mkdir(path.join(dataDirectory, 'backups'), { recursive: true });
  let restoreCalls = 0;
  const backup = createBackupStub(dataDirectory, async () => {
    restoreCalls += 1;
    return backupManifest;
  });
  const core = new Core({ modules: [] });
  await core.init();
  const api = await startApi(core, { backup });

  try {
    const response = await fetch(`${api.url}/backups/absent.tgz/restore`, { method: 'POST' });
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Backup not found' });
    assert.equal(restoreCalls, 0);
  } finally {
    await api.close();
    await core.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('system API rejects invalid backup names and path traversal', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vuesp-system-restore-invalid-'));
  const dataDirectory = path.join(root, 'data');
  await mkdir(path.join(dataDirectory, 'backups'), { recursive: true });
  await writeFile(path.join(root, 'evil.tgz'), 'outside');
  let restoreCalls = 0;
  const backup = createBackupStub(dataDirectory, async () => {
    restoreCalls += 1;
    return backupManifest;
  });
  const core = new Core({ modules: [] });
  await core.init();
  const api = await startApi(core, { backup });

  try {
    for (const name of ['backup.txt', '..%2Fevil.tgz', '.hidden.tgz']) {
      const response = await fetch(`${api.url}/backups/${name}/restore`, { method: 'POST' });
      assert.equal(response.status, 400, name);
      assert.deepEqual(await response.json(), { error: 'Invalid backup name' });
    }
    assert.equal(restoreCalls, 0);
  } finally {
    await api.close();
    await core.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('system API returns 400 for encrypted restore errors and forwards other failures', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vuesp-system-restore-error-'));
  const dataDirectory = path.join(root, 'data');
  const backupsDirectory = path.join(dataDirectory, 'backups');
  await mkdir(backupsDirectory, { recursive: true });
  await writeFile(path.join(backupsDirectory, 'encrypted.tgz.enc'), 'archive-content');
  await writeFile(path.join(backupsDirectory, 'broken.tgz'), 'archive-content');
  const backup = createBackupStub(dataDirectory, async (file) => {
    if (file.endsWith('.enc')) throw new Error('Backup is encrypted: passphrase is required');
    throw new Error('Archive is corrupted');
  });
  const { audit, entries } = createAuditStub();
  const core = new Core({ modules: [] });
  await core.init();
  const api = await startApi(core, { backup, audit });

  try {
    const encrypted = await fetch(`${api.url}/backups/encrypted.tgz.enc/restore`, { method: 'POST' });
    assert.equal(encrypted.status, 400);
    assert.deepEqual(await encrypted.json(), { error: 'Backup is encrypted: passphrase is required' });

    const broken = await fetch(`${api.url}/backups/broken.tgz/restore`, { method: 'POST' });
    assert.equal(broken.status, 500);

    assert.equal(entries.length, 2);
    assert.deepEqual(entries.map(entry => [entry.action, entry.result]), [
      ['system.restore', 'failed'],
      ['system.restore', 'failed'],
    ]);
  } finally {
    await api.close();
    await core.shutdown();
    await rm(root, { recursive: true, force: true });
  }
});

test('system API returns 503 when restoring without a backup service', async () => {
  const core = new Core({ modules: [] });
  await core.init();
  const api = await startApi(core);

  try {
    const response = await fetch(`${api.url}/backups/any.tgz/restore`, { method: 'POST' });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: 'Backup is not configured' });
  } finally {
    await api.close();
    await core.shutdown();
  }
});
