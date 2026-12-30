import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, rm, rename } from 'node:fs/promises';
import path from 'node:path';

import { x as extractTar } from 'tar';

import { isSafeArchivePath } from '@server/shared/security/archive.ts';
import { VoiceModelError } from './modelManager.ts';
import { resolveVoicePaths, type IVoicePaths } from './voicePaths.ts';

export const PIPER_PHONEMIZE_VERSION = '1.6.1';
export const PIPER_PHONEMIZE_LICENSE = 'GPL-3.0-or-later';

const REGISTRY_ROOT = 'https://registry.npmjs.org';
const MAIN_PACKAGE = 'piper-phonemize-node';
const MAIN_TARBALL_URL = `${REGISTRY_ROOT}/${MAIN_PACKAGE}/-/${MAIN_PACKAGE}-${PIPER_PHONEMIZE_VERSION}.tgz`;
const MAIN_INTEGRITY = 'sha512-ZO2nRYr1JmbkgfSqkCfnZFB7V+9G7o9dQnzxmqU6YwTZUyK/3IxO9D6IHPYYw8MWmx/3/ir7esxCIvFSbbK5mw==';

const PLATFORM_INTEGRITY: Record<string, string> = {
  'linux-x64': 'sha512-M4O2YZnQGvxcox1WKRQ0TUfldxrx4qV57VnnvH3vjSGhepQZmjvOGi1dMm5sw9X8tQ89FsZWVGLLhFHtEDOQew==',
  'linux-arm64': 'sha512-VQwEkn1+jLQO3NqHrlvqsZRZHg0/Mfp5ZoLOpqqJdKOgzkQa7sl0LitpXU5j6mDvc4MyN9CNNtGOU+x50JS+Pg==',
  'win-x64': 'sha512-zL8yoOKcpGfw8jYWxxJqkmAwV9ONPKDeSUn6ttAL0bJ6CUykHGfw0KZFB1Hju5/4gwrEjqYeoQxYcMbEoCWLGQ==',
  'win-arm64': 'sha512-XlUqcNED5Ae/wgJ2DVao9rNGrMKdJH5rB2xiLRdkJ0ZnoUlnZ0NANltyruYLUE+U86UEx4JPBSMRJyKhPgTXxw==',
  'win-ia32': 'sha512-848M0YX6plprp7xGUWSJdSSJnGX1RzNb7u4vee9x1bQbJQyieJQ4++jDN59dY93u5JSnJRpzVpyNqCr+s2L8gw==',
  'darwin-x64': 'sha512-pYYAcdA62Mx/uFnM52Ue7KB6zAA+APwFLJcXI5WsiS8RYAg7T/NRZZu8i6vkceR83QEEei9EakfKSQr0H6kMnQ==',
  'darwin-arm64': 'sha512-57lT2ab0SQyND+Kxl97oi4aCfKKqtes6xhRk5owDCepy/ps1OCuQ5oaKdGcqDI3kQ7m/vqmkBnJ/HDm0Za6bsQ==',
};

const DOWNLOAD_TIMEOUT_MS = 120_000;
const MAX_DOWNLOAD_BYTES = 32 * 1024 * 1024;

export interface IPiperPhonemizeStatus {
  installed: boolean;
  supported: boolean;
  version: string;
  platform: string;
  path?: string;
  license: string;
}

export interface IPiperPhonemizeManager {
  getStatus(): IPiperPhonemizeStatus;
  ensureInstalled(): Promise<IPiperPhonemizeStatus>;
}

export interface IPiperPhonemizeManagerOptions {
  paths?: IVoicePaths;
  dataDirectory?: string;
  componentsDir?: string;
}

const platformPrefix = (platform: string): string => (platform === 'win32' ? 'win' : platform);

export const piperPhonemizePlatformKey = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string => `${platformPrefix(platform)}-${arch}`;

const platformSuffix = (platform: NodeJS.Platform, arch: string): string | undefined => {
  if (platform === 'linux') return arch === 'x64' || arch === 'arm64' ? `linux-${arch}` : undefined;
  if (platform === 'darwin') return arch === 'x64' || arch === 'arm64' ? `darwin-${arch}` : undefined;
  if (platform === 'win32') {
    return arch === 'x64' || arch === 'arm64' || arch === 'ia32' ? `win-${arch}` : undefined;
  }
  return undefined;
};

const hasNativeAddon = (directory: string): boolean => {
  try {
    return readdirSync(directory).some(name => name.endsWith('.node'));
  } catch {
    return false;
  }
};

const nativeLibraryName = (platform: NodeJS.Platform): string => {
  if (platform === 'darwin') return 'libpiper_phonemize_core.dylib';
  if (platform === 'win32') return 'piper_phonemize_core.dll';
  return 'libpiper_phonemize_core.so';
};

const isDirectory = (directory: string): boolean => {
  try {
    return statSync(directory).isDirectory();
  } catch {
    return false;
  }
};

const isFile = (filePath: string): boolean => {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const isPiperPackageValid = (mainDirectory: string, platformDirectory: string): boolean => {
  try {
    const manifest = JSON.parse(readFileSync(path.join(mainDirectory, 'package.json'), 'utf8')) as unknown;
    if (
      typeof manifest !== 'object'
      || manifest === null
      || (manifest as { version?: unknown }).version !== PIPER_PHONEMIZE_VERSION
    ) {
      return false;
    }
    if (!isFile(path.join(mainDirectory, 'piper-phonemize.js'))) return false;
    if (!isFile(path.join(mainDirectory, 'addon.js'))) return false;
    if (!isDirectory(path.join(mainDirectory, 'espeak-ng-data'))) return false;
    if (!isDirectory(platformDirectory)) return false;
    if (!hasNativeAddon(platformDirectory)) return false;
    return isFile(path.join(platformDirectory, nativeLibraryName(process.platform)));
  } catch {
    return false;
  }
};

const verifyIntegrity = (data: Buffer, expected: string): void => {
  const [algorithm, digest] = expected.split('-', 2);
  if (algorithm !== 'sha512' || !digest) {
    throw new VoiceModelError(500, 'Invalid integrity metadata for piper-phonemize', 'INTEGRITY_MISMATCH');
  }
  const actual = createHash('sha512').update(data).digest('base64');
  if (actual !== digest) {
    throw new VoiceModelError(502, 'Integrity check failed for piper-phonemize download', 'INTEGRITY_MISMATCH');
  }
};

const downloadTooLarge = (): VoiceModelError => new VoiceModelError(
  502,
  `Downloaded piper-phonemize archive exceeds ${MAX_DOWNLOAD_BYTES} bytes`,
  'DOWNLOAD_TOO_LARGE',
);

const readResponseBytes = async (response: Response): Promise<Buffer> => {
  const declaredHeader = response.headers.get('content-length');
  if (declaredHeader) {
    const declared = Number(declaredHeader);
    if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) throw downloadTooLarge();
  }
  if (!response.body) {
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_DOWNLOAD_BYTES) throw downloadTooLarge();
    return data;
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_DOWNLOAD_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw downloadTooLarge();
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total);
};

const downloadBytes = async (url: string): Promise<Buffer> => {
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  } catch (error) {
    throw new VoiceModelError(
      502,
      `Failed to download piper-phonemize: ${error instanceof Error ? error.message : String(error)}`,
      'DOWNLOAD_FAILED',
    );
  }
  if (!response.ok) {
    throw new VoiceModelError(502, `Failed to download piper-phonemize: HTTP ${response.status}`, 'DOWNLOAD_FAILED');
  }
  try {
    return await readResponseBytes(response);
  } catch (error) {
    if (error instanceof VoiceModelError) throw error;
    throw new VoiceModelError(
      502,
      `Failed to download piper-phonemize: ${error instanceof Error ? error.message : String(error)}`,
      'DOWNLOAD_FAILED',
    );
  }
};

const extractNpmTarball = async (tarballPath: string, targetDir: string): Promise<void> => {
  await mkdir(targetDir, { recursive: true, mode: 0o700 });
  const unsafe: string[] = [];
  await extractTar({
    file: tarballPath,
    cwd: targetDir,
    strip: 1,
    filter: entry => {
      const normalized = entry.replaceAll('\\', '/').replace(/^\.\//, '');
      if (!isSafeArchivePath(entry) || (normalized !== 'package' && !normalized.startsWith('package/'))) {
        unsafe.push(entry);
        return false;
      }
      return true;
    },
  });
  if (unsafe.length) {
    throw new VoiceModelError(500, 'piper-phonemize archive contains unsafe paths', 'UNSAFE_ARCHIVE_PATH');
  }
};

export const createPiperPhonemizeManager = ({
  paths,
  dataDirectory,
  componentsDir,
}: IPiperPhonemizeManagerOptions = {}): IPiperPhonemizeManager => {
  const resolvedComponentsDir = componentsDir ?? paths?.componentsDir ?? resolveVoicePaths({ dataDirectory }).componentsDir;
  const suffix = platformSuffix(process.platform, process.arch);
  const platformKey = piperPhonemizePlatformKey();
  const installRoot = path.join(resolvedComponentsDir, 'piper-phonemize', PIPER_PHONEMIZE_VERSION);
  const nodeModulesDir = path.join(installRoot, 'node_modules');
  const mainPackageDir = path.join(nodeModulesDir, MAIN_PACKAGE);
  const platformPackageName = suffix ? `piper-phonemize-${suffix}` : '';
  const platformPackageDir = suffix ? path.join(nodeModulesDir, platformPackageName) : '';

  const isInstalledValid = (): boolean => {
    if (!suffix) return false;
    return isPiperPackageValid(mainPackageDir, platformPackageDir);
  };

  const getStatus = (): IPiperPhonemizeStatus => {
    const supported = Boolean(suffix);
    const installed = supported && isInstalledValid();
    return {
      installed,
      supported,
      version: PIPER_PHONEMIZE_VERSION,
      platform: platformKey,
      ...(installed ? { path: mainPackageDir } : {}),
      license: PIPER_PHONEMIZE_LICENSE,
    };
  };

  let pendingInstall: Promise<IPiperPhonemizeStatus> | null = null;

  const install = async (): Promise<IPiperPhonemizeStatus> => {
    if (!suffix) {
      throw new VoiceModelError(
        501,
        `piper-phonemize is not supported on ${platformKey}`,
        'UNSUPPORTED_PLATFORM',
      );
    }
    const platformIntegrity = PLATFORM_INTEGRITY[suffix];
    if (!platformIntegrity) {
      throw new VoiceModelError(501, `No piper-phonemize build for ${suffix}`, 'UNSUPPORTED_PLATFORM');
    }
    const platformUrl = `${REGISTRY_ROOT}/${platformPackageName}/-/${platformPackageName}-${PIPER_PHONEMIZE_VERSION}.tgz`;

    mkdirSync(path.dirname(installRoot), { recursive: true, mode: 0o700 });
    const stageDir = path.join(path.dirname(installRoot), `.tmp-${randomUUID()}`);
    mkdirSync(stageDir, { recursive: true, mode: 0o700 });
    try {
      const stageModules = path.join(stageDir, 'node_modules');
      mkdirSync(stageModules, { recursive: true, mode: 0o700 });

      const [mainData, platformData] = await Promise.all([
        downloadBytes(MAIN_TARBALL_URL),
        downloadBytes(platformUrl),
      ]);
      verifyIntegrity(mainData, MAIN_INTEGRITY);
      verifyIntegrity(platformData, platformIntegrity);

      const mainTarball = path.join(stageDir, `${MAIN_PACKAGE}.tgz`);
      const platformTarball = path.join(stageDir, `${platformPackageName}.tgz`);
      writeFileSync(mainTarball, mainData, { mode: 0o600 });
      writeFileSync(platformTarball, platformData, { mode: 0o600 });

      const stageMain = path.join(stageModules, MAIN_PACKAGE);
      const stagePlatform = path.join(stageModules, platformPackageName);
      await extractNpmTarball(mainTarball, stageMain);
      await extractNpmTarball(platformTarball, stagePlatform);
      rmSync(mainTarball, { force: true });
      rmSync(platformTarball, { force: true });

      if (!isPiperPackageValid(stageMain, stagePlatform)) {
        throw new VoiceModelError(500, 'Downloaded piper-phonemize package is incomplete', 'INSTALL_FAILED');
      }

      const backupDir = path.join(path.dirname(installRoot), `.backup-${randomUUID()}`);
      let hadExisting = false;
      if (existsSync(installRoot)) {
        await rename(installRoot, backupDir);
        hadExisting = true;
      }
      try {
        await rename(stageDir, installRoot);
      } catch (error) {
        if (hadExisting && existsSync(backupDir) && !existsSync(installRoot)) {
          try {
            await rename(backupDir, installRoot);
          } catch {
            // Best effort restore.
          }
        }
        throw new VoiceModelError(
          500,
          `Failed to install piper-phonemize: ${error instanceof Error ? error.message : String(error)}`,
          'INSTALL_FAILED',
        );
      }
      if (hadExisting) {
        await rm(backupDir, { recursive: true, force: true }).catch(() => undefined);
      }
    } finally {
      await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
    }
    return getStatus();
  };

  return {
    getStatus,
    ensureInstalled: () => {
      const current = getStatus();
      if (current.installed) return Promise.resolve(current);
      if (!current.supported) {
        return Promise.reject(new VoiceModelError(
          501,
          `piper-phonemize is not supported on ${current.platform}`,
          'UNSUPPORTED_PLATFORM',
        ));
      }
      if (!pendingInstall) {
        pendingInstall = install().finally(() => {
          pendingInstall = null;
        });
      }
      return pendingInstall;
    },
  };
};

const sharedManagers = new Map<string, IPiperPhonemizeManager>();

export const getPiperPhonemizeManager = (options: IPiperPhonemizeManagerOptions = {}): IPiperPhonemizeManager => {
  const paths = options.paths
    ?? (options.componentsDir
      ? undefined
      : resolveVoicePaths({ ...(options.dataDirectory ? { dataDirectory: options.dataDirectory } : {}) }));
  const componentsDir = options.componentsDir ?? paths?.componentsDir ?? resolveVoicePaths().componentsDir;
  const existing = sharedManagers.get(componentsDir);
  if (existing) return existing;
  const manager = createPiperPhonemizeManager({ ...(paths ? { paths } : {}), componentsDir });
  sharedManagers.set(componentsDir, manager);
  return manager;
};
