import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';
import { c as createTar } from 'tar';

import type { IReleaseManifest } from '@core/application/release.ts';
import { ReleaseLayout, canonicalManifest } from '@server/modules/update/application/releaseService.ts';
import { UpdateManager } from '@server/modules/update/application/updateManager.ts';
import { createUpdateRouter } from '@server/modules/update/api/updateRoutes.ts';

const setup = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'vuesp-update-manager-'));
  const source = path.join(root, 'source');
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, 'package.json'), JSON.stringify({ version: '1.1.0' }));
  const artifact = path.join(root, 'release.tgz');
  await createTar({ file: artifact, gzip: true, cwd: source }, ['.']);

  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const manifest: IReleaseManifest = {
    appVersion: '1.1.0',
    channel: 'stable',
    releasedAt: new Date().toISOString(),
    platform: 'linux-x64',
    url: 'https://example.invalid/release.tgz',
    sha256: createHash('sha256').update(await readFile(artifact)).digest('hex'),
    signature: '',
    dataSchema: 1,
    moduleApiVersion: 2,
    cloudProtocol: 1,
    size: (await stat(artifact)).size,
  };
  manifest.signature = sign(null, Buffer.from(canonicalManifest(manifest)), privateKey).toString('base64');
  const manifestPath = path.join(root, 'manifest.json');
  await writeFile(manifestPath, JSON.stringify(manifest));

  const layout = new ReleaseLayout(root);
  await mkdir(path.join(root, 'releases', '1.0.0'), { recursive: true });
  await layout.switchTo('1.0.0');

  return {
    root,
    artifact,
    manifest,
    privateKey,
    manifestPath,
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    layout,
    statePath: path.join(root, 'update-state.json'),
  };
};

test('update manager reports status, checks, applies and rolls back', async () => {
  const { root, artifact, manifestPath, publicKey, layout, statePath } = await setup();
  try {
    const manager = new UpdateManager({
      releaseRoot: root,
      statePath,
      publicKey,
      manifestSource: manifestPath,
      currentVersion: '1.0.0',
      currentDataSchema: 1,
    });

    const initial = await manager.status();
    assert.equal(initial.enabled, true);
    assert.equal(initial.current, '1.0.0');
    assert.deepEqual(initial.releases, ['1.0.0']);

    const check = await manager.check(artifact);
    assert.equal(check.available, true);
    assert.equal(check.manifest?.appVersion, '1.1.0');

    const result = await manager.apply(artifact);
    assert.equal(result.status, 'done');
    assert.equal(await layout.currentVersion(), '1.1.0');
    assert.equal((await manager.status()).state?.status, 'done');

    const rolled = await manager.rollback();
    assert.deepEqual(rolled, { from: '1.1.0', to: '1.0.0' });
    assert.equal(await layout.currentVersion(), '1.0.0');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('downloads the artifact when only a manifest source is present', async () => {
  const { root, artifact, manifest, privateKey, publicKey, layout, statePath } = await setup();
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'application/octet-stream');
    createReadStream(artifact).pipe(response);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const manifestPath = path.join(root, 'manifest-download.json');

  try {
    const signed: IReleaseManifest = { ...manifest, url: `http://127.0.0.1:${address.port}/release.tgz` };
    signed.signature = sign(null, Buffer.from(canonicalManifest(signed)), privateKey).toString('base64');
    await writeFile(manifestPath, JSON.stringify(signed));

    const manager = new UpdateManager({
      releaseRoot: root,
      statePath,
      publicKey,
      manifestSource: manifestPath,
      currentVersion: '1.0.0',
      currentDataSchema: 1,
    });
    const result = await manager.apply();
    assert.equal(result.status, 'done');
    assert.equal(await layout.currentVersion(), '1.1.0');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    await rm(root, { recursive: true, force: true });
  }
});

test('update API exposes desktop mode flag', async () => {
  const app = express();
  app.use('/update', createUpdateRouter(undefined, { selfUpdate: false, desktop: true }));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');

  try {
    const status = await (await fetch(`http://127.0.0.1:${address.port}/update`)).json();
    assert.equal(status.desktop, true);
    assert.equal(status.selfUpdate, false);
    assert.equal(status.canInstall, process.platform === 'linux');
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
  }
});

test('desktop update API rejects apply without a manager or available release', async () => {
  const { root, statePath } = await setup();
  const manager = new UpdateManager({
    releaseRoot: root,
    statePath,
    currentVersion: '1.0.0',
    currentDataSchema: 1,
  });
  const app = express();
  app.use('/update', createUpdateRouter(manager, { selfUpdate: false, desktop: true }));
  app.use('/missing', createUpdateRouter(undefined, { selfUpdate: false, desktop: true }));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const missing = await fetch(`${base}/missing/apply`, { method: 'POST' });
    assert.equal(missing.status, 503);

    const apply = await fetch(`${base}/update/apply`, { method: 'POST' });
    assert.equal(apply.status, 409);
    const body = await apply.json();
    assert.equal(body.available, false);
    assert.match(body.reason, /Manifest source is not configured/);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    await rm(root, { recursive: true, force: true });
  }
});

test('desktop update API downloads, verifies and installs the package', async () => {
  const { root, manifest: baseManifest, privateKey, publicKey, statePath } = await setup();
  const packageBytes = Buffer.from('fake-deb-package');
  const packageServer = createServer((_request, response) => {
    response.setHeader('content-type', 'application/octet-stream');
    response.end(packageBytes);
  });
  await new Promise<void>(resolve => packageServer.listen(0, '127.0.0.1', resolve));
  const packageAddress = packageServer.address();
  assert.ok(packageAddress && typeof packageAddress === 'object');
  const manifestPath = path.join(root, 'manifest-desktop.json');
  const signedManifest = (sha256: string): IReleaseManifest => {
    const manifest: IReleaseManifest = {
      ...baseManifest,
      url: `http://127.0.0.1:${packageAddress.port}/vuesp-hub_${baseManifest.appVersion}_amd64.deb`,
      sha256,
    };
    manifest.signature = sign(null, Buffer.from(canonicalManifest(manifest)), privateKey).toString('base64');
    return manifest;
  };
  await writeFile(manifestPath, JSON.stringify(signedManifest(createHash('sha256').update(packageBytes).digest('hex'))));

  const manager = new UpdateManager({
    releaseRoot: root,
    statePath,
    publicKey,
    manifestSource: manifestPath,
    currentVersion: '1.0.0',
    currentDataSchema: 1,
  });
  let installed = false;
  let invocation: { command: string; args: string[]; timeout: number; content: string } | undefined;
  const app = express();
  app.use('/update', createUpdateRouter(manager, {
    selfUpdate: false,
    desktop: true,
    onInstalled: () => {
      installed = true;
    },
    runCommand: async (command, args, options) => {
      const debPath = args[args.length - 1] ?? '';
      invocation = { command, args, timeout: options.timeout, content: await readFile(debPath, 'utf8') };
      return { stdout: 'ok', stderr: '' };
    },
  }));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/update`;

  try {
    const response = await fetch(`${base}/apply`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'installed', version: baseManifest.appVersion, restartRequired: true });
    assert.equal(invocation?.command, 'pkexec');
    assert.equal(invocation?.args[0], 'apt-get');
    assert.deepEqual(invocation?.args.slice(1, 4), ['install', '-y', '--allow-downgrades']);
    assert.ok(invocation?.args[4]?.endsWith(`vuesp-hub_${baseManifest.appVersion}_amd64.deb`));
    assert.ok((invocation?.timeout ?? 0) >= 60_000);
    assert.equal(invocation?.content, packageBytes.toString());
    assert.equal(existsSync(invocation?.args[4] ?? ''), false);
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(installed, true);

    // A checksum mismatch fails before invoking pkexec.
    await writeFile(manifestPath, JSON.stringify(signedManifest('0'.repeat(64))));
    invocation = undefined;
    installed = false;
    const mismatch = await fetch(`${base}/apply`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    assert.equal(mismatch.status, 409);
    const mismatchBody = await mismatch.json();
    assert.equal(mismatchBody.code, 'DESKTOP_INSTALL_FAILED');
    assert.match(mismatchBody.error, /SHA-256 mismatch/);
    assert.equal(invocation, undefined);
    assert.equal(installed, false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    await new Promise<void>((resolve, reject) => packageServer.close(error => (error ? reject(error) : resolve())));
    await rm(root, { recursive: true, force: true });
  }
});

test('disabled update manager and API guards', async () => {
  const { root, publicKey, statePath } = await setup();
  const manager = new UpdateManager({
    releaseRoot: root,
    statePath,
    currentVersion: '1.0.0',
    currentDataSchema: 1,
  });
  const app = express();
  app.use(express.json());
  app.use('/update', createUpdateRouter(manager, { selfUpdate: false, onExit: () => undefined }));
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const base = `http://127.0.0.1:${address.port}/update`;

  try {
    const status = await (await fetch(base)).json();
    assert.equal(status.enabled, false);
    assert.equal(status.selfUpdate, false);
    assert.equal(status.desktop, false);
    assert.equal(status.canInstall, false);

    const apply = await fetch(`${base}/apply`, { method: 'POST', headers: { 'content-type': 'application/json' } });
    assert.equal(apply.status, 409);
    assert.equal((await apply.json()).code, 'SELF_UPDATE_DISABLED');

    // A configured-but-unsigned manager fails the check before touching files.
    const configured = new UpdateManager({
      releaseRoot: root,
      statePath,
      publicKey,
      manifestSource: path.join(root, 'missing.json'),
      currentVersion: '1.0.0',
      currentDataSchema: 1,
    });
    await assert.rejects(configured.check(), /ENOENT|no such file/i);
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve())));
    await rm(root, { recursive: true, force: true });
  }
});
