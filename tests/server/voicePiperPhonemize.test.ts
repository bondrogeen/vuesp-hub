import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  PIPER_PHONEMIZE_VERSION,
  createPiperPhonemizeManager,
} from '@server/modules/voice/piperPhonemize.ts';

const platformSuffix = (): string => (
  process.platform === 'win32'
    ? `win-${process.arch}`
    : `${process.platform}-${process.arch}`
);

const nativeLibraryName = (): string => {
  if (process.platform === 'darwin') return 'libpiper_phonemize_core.dylib';
  if (process.platform === 'win32') return 'piper_phonemize_core.dll';
  return 'libpiper_phonemize_core.so';
};

const createPackage = (componentsDir: string): (() => void) => {
  const modulesDir = path.join(
    componentsDir,
    'piper-phonemize',
    PIPER_PHONEMIZE_VERSION,
    'node_modules',
  );
  const mainDir = path.join(modulesDir, 'piper-phonemize-node');
  const platformDir = path.join(modulesDir, `piper-phonemize-${platformSuffix()}`);
  mkdirSync(path.join(mainDir, 'espeak-ng-data'), { recursive: true });
  mkdirSync(platformDir, { recursive: true });
  writeFileSync(path.join(mainDir, 'package.json'), JSON.stringify({ version: PIPER_PHONEMIZE_VERSION }));
  writeFileSync(path.join(mainDir, 'piper-phonemize.js'), 'module.exports = {};\n');
  writeFileSync(path.join(mainDir, 'addon.js'), 'module.exports = {};\n');
  writeFileSync(path.join(platformDir, 'piper-phonemize.node'), '');
  writeFileSync(path.join(platformDir, nativeLibraryName()), '');
  return () => {
    rmSync(mainDir, { recursive: true, force: true });
    rmSync(platformDir, { recursive: true, force: true });
  };
};

test('piper-phonemize status rejects incomplete installations and accepts complete ones', () => {
  const componentsDir = mkdtempSync(path.join(os.tmpdir(), 'vuesp-piper-'));
  const manager = createPiperPhonemizeManager({ componentsDir });
  try {
    assert.equal(manager.getStatus().supported, true);
    assert.equal(manager.getStatus().installed, false);
    assert.equal(manager.getStatus().license, 'GPL-3.0-or-later');

    const removeMainFiles = createPackage(componentsDir);
    assert.equal(manager.getStatus().installed, true);

    rmSync(
      path.join(
        componentsDir,
        'piper-phonemize',
        PIPER_PHONEMIZE_VERSION,
        'node_modules',
        'piper-phonemize-node',
        'piper-phonemize.js',
      ),
    );
    assert.equal(manager.getStatus().installed, false);

    removeMainFiles();
    const removePlatformFiles = createPackage(componentsDir);
    rmSync(
      path.join(
        componentsDir,
        'piper-phonemize',
        PIPER_PHONEMIZE_VERSION,
        'node_modules',
        `piper-phonemize-${platformSuffix()}`,
        nativeLibraryName(),
      ),
    );
    assert.equal(manager.getStatus().installed, false);
    removePlatformFiles();
  } finally {
    rmSync(componentsDir, { recursive: true, force: true });
  }
});
