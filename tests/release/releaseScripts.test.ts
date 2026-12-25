import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { verifyManifest } from '@server/modules/update/application/releaseService.ts';

const root = path.resolve(import.meta.dirname, '../..');

const nodeScript = (script: string, args: string[], options: { cwd?: string; env?: Record<string, string> } = {}) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd ?? root,
    env: { ...process.env, ...options.env },
    encoding: 'utf8',
  });

test('make-manifest signs a manifest verifiable by releaseService', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vuesp-manifest-test-'));
  try {
    const artifact = path.join(directory, 'vuesp-hub_9.9.9_amd64.deb');
    const artifactContent = Buffer.from('fake artifact');
    await writeFile(artifact, artifactContent);
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const out = path.join(directory, 'manifest-linux-x64.json');

    const result = nodeScript('scripts/release/make-manifest.mjs', [
      '--platform',
      'linux-x64',
      '--artifact',
      artifact,
      '--url',
      'https://example.invalid/vuesp-hub_9.9.9_amd64.deb',
      '--version',
      '9.9.9',
      '--notes-url',
      'https://example.invalid/notes',
      '--out',
      out,
    ], { env: { UPDATE_SIGNING_KEY: privatePem } });
    assert.equal(result.status, 0, result.stderr);

    const manifest = JSON.parse(await readFile(out, 'utf8'));
    assert.equal(manifest.appVersion, '9.9.9');
    assert.equal(manifest.channel, 'stable');
    assert.equal(manifest.platform, 'linux-x64');
    assert.equal(manifest.size, artifactContent.length);
    assert.equal(manifest.dataSchema, 1);
    assert.equal(manifest.moduleApiVersion, 1);
    assert.equal(manifest.cloudProtocol, 1);
    assert.equal(manifest.notesUrl, 'https://example.invalid/notes');
    assert.equal(verifyManifest(manifest, publicPem, artifact).ok, true);
    assert.equal(verifyManifest({ ...manifest, appVersion: '9.9.10' }, publicPem).ok, false);

    const missingKey = nodeScript('scripts/release/make-manifest.mjs', [
      '--platform',
      'linux-x64',
      '--artifact',
      artifact,
      '--url',
      'https://example.invalid/vuesp-hub_9.9.9_amd64.deb',
      '--out',
      out,
    ], { env: { UPDATE_SIGNING_KEY: '' } });
    assert.notEqual(missingKey.status, 0);
    assert.match(missingKey.stderr, /UPDATE_SIGNING_KEY is required/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('build-apt-repo builds Packages/Release and preserves older pool packages', async (t) => {
  const dpkg = spawnSync('dpkg-deb', ['--version'], { encoding: 'utf8' });
  if (dpkg.error || dpkg.status !== 0) {
    t.skip('dpkg-deb is not available');
    return;
  }

  const directory = await mkdtemp(path.join(tmpdir(), 'vuesp-apt-test-'));
  const buildDeb = async (version: string) => {
    const packageRoot = path.join(directory, `pkg-${version}`);
    await mkdir(path.join(packageRoot, 'DEBIAN'), { recursive: true });
    await writeFile(
      path.join(packageRoot, 'DEBIAN', 'control'),
      [
        'Package: vuesp-hub',
        `Version: ${version}`,
        'Architecture: amd64',
        'Maintainer: Test <test@example.invalid>',
        'Description: Test package',
        ' Extended description',
        '',
      ].join('\n'),
    );
    const deb = path.join(directory, `vuesp-hub_${version}_amd64.deb`);
    const built = spawnSync('dpkg-deb', ['--build', packageRoot, deb], { encoding: 'utf8' });
    assert.equal(built.status, 0, built.stderr);
    return deb;
  };

  try {
    const first = await buildDeb('9.9.8');
    const firstRun = nodeScript('scripts/release/build-apt-repo.mjs', ['--out', path.join(directory, 'repo'), '--deb', first]);
    assert.equal(firstRun.status, 0, firstRun.stderr);

    const second = await buildDeb('9.9.9');
    const secondRun = nodeScript('scripts/release/build-apt-repo.mjs', ['--out', path.join(directory, 'repo'), second]);
    assert.equal(secondRun.status, 0, secondRun.stderr);

    const aptRoot = path.join(directory, 'repo', 'apt');
    const poolDir = path.join(aptRoot, 'pool', 'main', 'v', 'vuesp-hub');
    assert.equal(existsSync(path.join(poolDir, 'vuesp-hub_9.9.8_amd64.deb')), true);
    assert.equal(existsSync(path.join(poolDir, 'vuesp-hub_9.9.9_amd64.deb')), true);

    const packages = await readFile(path.join(aptRoot, 'dists', 'stable', 'main', 'binary-amd64', 'Packages'), 'utf8');
    assert.match(packages, /Package: vuesp-hub\nVersion: 9\.9\.8/);
    assert.match(packages, /Package: vuesp-hub\nVersion: 9\.9\.9/);
    assert.match(packages, /Filename: pool\/main\/v\/vuesp-hub\/vuesp-hub_9\.9\.9_amd64\.deb/);
    assert.match(packages, /SHA256: [a-f0-9]{64}/);
    assert.equal(existsSync(path.join(aptRoot, 'dists', 'stable', 'main', 'binary-amd64', 'Packages.gz')), true);

    const release = await readFile(path.join(aptRoot, 'dists', 'stable', 'Release'), 'utf8');
    assert.match(release, /^Origin: Vuesp Hub$/m);
    assert.match(release, /^Label: Vuesp Hub$/m);
    assert.match(release, /^Suite: stable$/m);
    assert.match(release, /^Codename: stable$/m);
    assert.match(release, /^Architectures: amd64$/m);
    assert.match(release, /^Components: main$/m);
    assert.match(release, /main\/binary-amd64\/Packages$/m);
    assert.match(release, /main\/binary-amd64\/Packages\.gz$/m);
    assert.equal(existsSync(path.join(aptRoot, 'dists', 'stable', 'Release.gpg')), false);
    assert.equal(existsSync(path.join(aptRoot, 'dists', 'stable', 'InRelease')), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
