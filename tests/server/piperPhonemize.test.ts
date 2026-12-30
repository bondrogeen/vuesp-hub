import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { VoiceModelError } from '@server/modules/voice/modelManager.ts';
import {
  PIPER_PHONEMIZE_LICENSE,
  PIPER_PHONEMIZE_VERSION,
  createPiperPhonemizeManager,
  piperPhonemizePlatformKey,
  type IPiperPhonemizeManager,
} from '@server/modules/voice/piperPhonemize.ts';

const platformSupported = (
  process.platform === 'linux' && (process.arch === 'x64' || process.arch === 'arm64')
) || (
  process.platform === 'darwin' && (process.arch === 'x64' || process.arch === 'arm64')
) || (
  process.platform === 'win32' && ['x64', 'arm64', 'ia32'].includes(process.arch)
);

const nativeLibraryName = (): string => {
  if (process.platform === 'darwin') return 'libpiper_phonemize_core.dylib';
  if (process.platform === 'win32') return 'piper_phonemize_core.dll';
  return 'libpiper_phonemize_core.so';
};

const createTempComponentsDir = (): { root: string; componentsDir: string; cleanup: () => void } => {
  const root = mkdtempSync(path.join(tmpdir(), 'vuesp-piper-phonemize-'));
  return {
    root,
    componentsDir: path.join(root, 'components'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
};

const installRootFor = (componentsDir: string): string =>
  path.join(componentsDir, 'piper-phonemize', PIPER_PHONEMIZE_VERSION);

const mainPackageDirFor = (componentsDir: string): string =>
  path.join(installRootFor(componentsDir), 'node_modules', 'piper-phonemize-node');

const platformPackageDirFor = (componentsDir: string): string =>
  path.join(
    installRootFor(componentsDir),
    'node_modules',
    `piper-phonemize-${piperPhonemizePlatformKey()}`,
  );

const writeValidInstallation = (componentsDir: string): void => {
  const mainDir = mainPackageDirFor(componentsDir);
  const platformDir = platformPackageDirFor(componentsDir);
  mkdirSync(path.join(mainDir, 'espeak-ng-data'), { recursive: true });
  mkdirSync(platformDir, { recursive: true });
  writeFileSync(path.join(mainDir, 'package.json'), JSON.stringify({ name: 'piper-phonemize-node', version: PIPER_PHONEMIZE_VERSION }));
  writeFileSync(path.join(mainDir, 'piper-phonemize.js'), 'module.exports = {};\n');
  writeFileSync(path.join(mainDir, 'addon.js'), 'module.exports = {};\n');
  writeFileSync(path.join(platformDir, 'piper_phonemize.node'), 'native');
  writeFileSync(path.join(platformDir, nativeLibraryName()), 'native library');
};

const isVoiceModelError = (expected: { status?: number; code?: string; message?: RegExp }) =>
  (error: unknown): boolean => {
    assert.ok(error instanceof VoiceModelError, `expected VoiceModelError, got ${String(error)}`);
    if (expected.status !== undefined) assert.equal(error.status, expected.status);
    if (expected.code !== undefined) assert.equal(error.code, expected.code);
    if (expected.message !== undefined) assert.match(error.message, expected.message);
    return true;
  };

test('piperPhonemizePlatformKey maps Node platform and arch to npm package suffixes', () => {
  assert.equal(piperPhonemizePlatformKey('linux', 'x64'), 'linux-x64');
  assert.equal(piperPhonemizePlatformKey('linux', 'arm64'), 'linux-arm64');
  assert.equal(piperPhonemizePlatformKey('linux', 'ia32'), 'linux-ia32');
  assert.equal(piperPhonemizePlatformKey('darwin', 'x64'), 'darwin-x64');
  assert.equal(piperPhonemizePlatformKey('darwin', 'arm64'), 'darwin-arm64');
  assert.equal(piperPhonemizePlatformKey('win32', 'x64'), 'win-x64');
  assert.equal(piperPhonemizePlatformKey('win32', 'arm64'), 'win-arm64');
  assert.equal(piperPhonemizePlatformKey('win32', 'ia32'), 'win-ia32');
  assert.equal(piperPhonemizePlatformKey('freebsd', 'x64'), 'freebsd-x64');
  assert.equal(piperPhonemizePlatformKey(), piperPhonemizePlatformKey(process.platform, process.arch));
});

test('piper-phonemize status reports empty directory, current platform support and license', () => {
  const temp = createTempComponentsDir();
  try {
    const manager = createPiperPhonemizeManager({ componentsDir: temp.componentsDir });
    const status = manager.getStatus();
    assert.equal(status.installed, false);
    assert.equal(status.supported, platformSupported);
    assert.equal(status.version, PIPER_PHONEMIZE_VERSION);
    assert.equal(status.version, '1.6.1');
    assert.equal(status.license, PIPER_PHONEMIZE_LICENSE);
    assert.equal(status.license, 'GPL-3.0-or-later');
    assert.equal(status.platform, piperPhonemizePlatformKey());
    assert.equal(status.path, undefined);
  } finally {
    temp.cleanup();
  }
});

test('piper-phonemize validates a complete installation and rejects partial or broken files', { skip: !platformSupported }, () => {
  const temp = createTempComponentsDir();
  try {
    writeValidInstallation(temp.componentsDir);
    const manager = createPiperPhonemizeManager({ componentsDir: temp.componentsDir });
    const valid = manager.getStatus();
    assert.equal(valid.installed, true);
    assert.equal(valid.path, mainPackageDirFor(temp.componentsDir));

    const mainDir = mainPackageDirFor(temp.componentsDir);
    const platformDir = platformPackageDirFor(temp.componentsDir);
    const packageJson = path.join(mainDir, 'package.json');
    const originalPackageJson = JSON.stringify({ name: 'piper-phonemize-node', version: PIPER_PHONEMIZE_VERSION });

    writeFileSync(packageJson, JSON.stringify({ version: '1.6.0' }));
    assert.equal(manager.getStatus().installed, false);
    writeFileSync(packageJson, 'not json');
    assert.equal(manager.getStatus().installed, false);
    writeFileSync(packageJson, originalPackageJson);
    assert.equal(manager.getStatus().installed, true);

    rmSync(path.join(mainDir, 'piper-phonemize.js'));
    assert.equal(manager.getStatus().installed, false);
    writeFileSync(path.join(mainDir, 'piper-phonemize.js'), 'module.exports = {};\n');
    assert.equal(manager.getStatus().installed, true);

    rmSync(path.join(mainDir, 'addon.js'));
    assert.equal(manager.getStatus().installed, false);
    writeFileSync(path.join(mainDir, 'addon.js'), 'module.exports = {};\n');
    assert.equal(manager.getStatus().installed, true);

    rmSync(path.join(mainDir, 'espeak-ng-data'), { recursive: true });
    assert.equal(manager.getStatus().installed, false);
    mkdirSync(path.join(mainDir, 'espeak-ng-data'), { recursive: true });
    assert.equal(manager.getStatus().installed, true);

    const nodeFile = path.join(platformDir, 'piper_phonemize.node');
    rmSync(nodeFile);
    assert.equal(manager.getStatus().installed, false);
    writeFileSync(nodeFile, 'native');
    assert.equal(manager.getStatus().installed, true);

    const libraryFile = path.join(platformDir, nativeLibraryName());
    rmSync(libraryFile);
    assert.equal(manager.getStatus().installed, false);
    writeFileSync(libraryFile, 'native library');
    assert.equal(manager.getStatus().installed, true);

    rmSync(platformDir, { recursive: true });
    assert.equal(manager.getStatus().installed, false);

    // Missing package.json is also invalid.
    rmSync(mainDir, { recursive: true });
    assert.equal(manager.getStatus().installed, false);
  } finally {
    temp.cleanup();
  }
});

test('piper-phonemize ensureInstalled skips downloads when already installed', { skip: !platformSupported }, async () => {
  const temp = createTempComponentsDir();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    throw new Error('fetch should not be called');
  }) as typeof fetch;
  try {
    writeValidInstallation(temp.componentsDir);
    const manager = createPiperPhonemizeManager({ componentsDir: temp.componentsDir });
    const status = await manager.ensureInstalled();
    assert.equal(status.installed, true);
    assert.equal(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    temp.cleanup();
  }
});

test('piper-phonemize ensureInstalled rejects on HTTP errors without leaving an installation', { skip: !platformSupported }, async () => {
  const temp = createTempComponentsDir();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response('bad gateway', { status: 502 })) as typeof fetch;
  try {
    const manager = createPiperPhonemizeManager({ componentsDir: temp.componentsDir });
    await assert.rejects(
      manager.ensureInstalled(),
      isVoiceModelError({ status: 502, code: 'DOWNLOAD_FAILED', message: /HTTP 502/ }),
    );
    assert.equal(existsSync(installRootFor(temp.componentsDir)), false);
    const parent = path.join(temp.componentsDir, 'piper-phonemize');
    if (existsSync(parent)) {
      assert.deepEqual(readdirSync(parent), []);
    }
    assert.equal(manager.getStatus().installed, false);
  } finally {
    globalThis.fetch = originalFetch;
    temp.cleanup();
  }
});

test('piper-phonemize ensureInstalled rejects broken integrity without leaving an installation', { skip: !platformSupported }, async () => {
  const temp = createTempComponentsDir();
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = (async () => {
    fetchCalls += 1;
    return new Response(Buffer.from('not a valid tarball'), {
      status: 200,
      headers: { 'content-type': 'application/octet-stream' },
    });
  }) as typeof fetch;
  try {
    const manager = createPiperPhonemizeManager({ componentsDir: temp.componentsDir });
    await assert.rejects(
      manager.ensureInstalled(),
      isVoiceModelError({ status: 502, code: 'INTEGRITY_MISMATCH', message: /Integrity check failed/ }),
    );
    assert.equal(fetchCalls, 2);
    assert.equal(existsSync(installRootFor(temp.componentsDir)), false);
    const parent = path.join(temp.componentsDir, 'piper-phonemize');
    if (existsSync(parent)) {
      assert.deepEqual(readdirSync(parent), []);
    }
    assert.equal(manager.getStatus().installed, false);
  } finally {
    globalThis.fetch = originalFetch;
    temp.cleanup();
  }
});

test('piper-phonemize ensureInstalled maps network failures to DOWNLOAD_FAILED', { skip: !platformSupported }, async () => {
  const temp = createTempComponentsDir();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError('network down');
  }) as typeof fetch;
  try {
    const manager: IPiperPhonemizeManager = createPiperPhonemizeManager({ componentsDir: temp.componentsDir });
    await assert.rejects(
      manager.ensureInstalled(),
      isVoiceModelError({ status: 502, code: 'DOWNLOAD_FAILED', message: /network down/ }),
    );
    assert.equal(existsSync(installRootFor(temp.componentsDir)), false);
  } finally {
    globalThis.fetch = originalFetch;
    temp.cleanup();
  }
});
