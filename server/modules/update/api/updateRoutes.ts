import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import express from 'express';

import type { IReleaseManifest } from '@core/application/release.ts';
import type { UpdateManager } from '@server/modules/update/application/updateManager.ts';
import { errorMessage } from '@root/shared/errors.ts';

export interface IUpdateInstallResult {
  stdout: string;
  stderr: string;
}

export type TUpdateInstallRunner = (
  command: string,
  args: string[],
  options: { timeout: number },
) => Promise<IUpdateInstallResult>;

export interface IUpdateRouterOptions {
  /** Self-update replaces files and exits; a supervisor must restart the hub. */
  selfUpdate: boolean;
  /** Desktop packages are installed through the OS package manager. */
  desktop?: boolean;
  onExit?: (code: number) => void;
  onInstalled?: () => void;
  /** Test hooks for the desktop package installer. */
  fetchImpl?: typeof fetch;
  runCommand?: TUpdateInstallRunner;
}

const DESKTOP_INSTALL_TIMEOUT_MS = 10 * 60 * 1000;

const defaultRunCommand: TUpdateInstallRunner = (command, args, { timeout }) =>
  new Promise((resolve, reject) => {
    execFile(command, args, { timeout, maxBuffer: 10 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ stdout, stderr });
        return;
      }
      const code = (error as { code?: string | number }).code;
      const output = `${stderr || ''}${stdout || ''}`.trim();
      if (code === 126) {
        reject(new Error('Package installation was cancelled.'));
        return;
      }
      if (code === 127) {
        reject(new Error('Administrator authorization failed.'));
        return;
      }
      reject(new Error(output || error.message));
    });
  });

const downloadPackage = async (manifest: IReleaseManifest, fetchImpl: typeof fetch, directory: string): Promise<string> => {
  const url = new URL(manifest.url);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`Release package URL must use HTTP(S): ${manifest.url}`);
  }
  const baseName = path.basename(url.pathname);
  const fileName = baseName.endsWith('.deb') ? baseName : `vuesp-hub_${manifest.appVersion}_amd64.deb`;
  const file = path.join(directory, fileName);
  const response = await fetchImpl(manifest.url);
  if (!response.ok) throw new Error(`Release package download failed: HTTP ${response.status}`);
  if (!response.body) throw new Error('Release package download returned an empty body');

  const hash = createHash('sha256');
  const body = Readable.fromWeb(response.body as unknown as import('node:stream/web').ReadableStream);
  body.on('data', chunk => hash.update(chunk));
  await pipeline(body, createWriteStream(file, { mode: 0o600 }));

  const actual = hash.digest('hex');
  const expected = manifest.sha256.trim().toLowerCase();
  if (actual !== expected) {
    throw new Error(`Package SHA-256 mismatch: expected ${expected}, got ${actual}`);
  }
  return file;
};

const installDesktopPackage = async (
  manifest: IReleaseManifest,
  fetchImpl: typeof fetch,
  runCommand: TUpdateInstallRunner,
): Promise<void> => {
  const directory = await mkdtemp(path.join(tmpdir(), 'vuesp-hub-update-'));
  try {
    const file = await downloadPackage(manifest, fetchImpl, directory);
    await runCommand('pkexec', ['apt-get', 'install', '-y', '--allow-downgrades', file], { timeout: DESKTOP_INSTALL_TIMEOUT_MS });
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }
};

/**
 * `/api/v1/system/update` — status, check, and (when enabled) apply/rollback.
 *
 * Applying from the running process cannot restart itself safely without a
 * supervisor, so it is opt-in through `VUESP_ALLOW_SELF_UPDATE=1`. The CLI
 * (`vuesp-hub update apply`) is the default path. Linux desktop packages are
 * installed through pkexec/apt instead.
 */
const disabled = { enabled: false, current: null, releases: [], state: null };

export const createUpdateRouter = (
  manager: UpdateManager | undefined,
  {
    selfUpdate,
    desktop = false,
    onExit = code => process.exit(code),
    onInstalled,
    fetchImpl = fetch,
    runCommand = defaultRunCommand,
  }: IUpdateRouterOptions,
) => {
  const router = express.Router();
  const canInstall = Boolean(desktop && process.platform === 'linux');

  router.get('/', async (_request, response, next) => {
    try {
      const flags = { selfUpdate, desktop, canInstall };
      response.json(manager ? { ...(await manager.status()), ...flags } : { ...disabled, ...flags });
    } catch (error) {
      next(error);
    }
  });

  const unavailable = (response: express.Response): void => {
    response.status(503).json({ error: 'Updates are not configured. Set VUESP_RELEASE_ROOT.' });
  };

  router.post('/check', async (_request, response, next) => {
    try {
      if (!manager) {
        unavailable(response);
        return;
      }
      response.json(await manager.check());
    } catch (error) {
      next(error);
    }
  });

  router.post('/apply', async (_request, response, next) => {
    try {
      if (!manager) {
        unavailable(response);
        return;
      }
      if (selfUpdate) {
        const check = await manager.check();
        if (!check.available) {
          response.status(409).json(check);
          return;
        }
        response.status(202).json({ status: 'scheduled', version: check.manifest?.appVersion });
        setTimeout(() => {
          void manager.apply()
            .then(result => {
              console.log(`Self-update finished: ${result.status} ${result.fromVersion} → ${result.toVersion}`);
              onExit(result.ok ? 0 : 1);
            })
            .catch(error => {
              console.error('Self-update failed:', error);
              onExit(1);
            });
        }, 250);
        return;
      }
      if (canInstall) {
        const check = await manager.check();
        if (!check.available || !check.manifest) {
          response.status(409).json(check);
          return;
        }
        const manifest = check.manifest;
        try {
          await installDesktopPackage(manifest, fetchImpl, runCommand);
        } catch (error) {
          response.status(409).json({ error: errorMessage(error), code: 'DESKTOP_INSTALL_FAILED' });
          return;
        }
        response.status(200).json({ status: 'installed', version: manifest.appVersion, restartRequired: true });
        setTimeout(() => {
          try {
            if (onInstalled) onInstalled();
            else console.log('Desktop update installed; restart Vuesp Hub to finish.');
          } catch (error) {
            console.error('Desktop update restart hook failed:', error);
          }
        }, 250);
        return;
      }
      response.status(409).json({
        error: 'Self-update is disabled. Run `vuesp-hub update apply` while the service is stopped.',
        code: 'SELF_UPDATE_DISABLED',
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/rollback', async (request, response, next) => {
    try {
      if (!manager) {
        unavailable(response);
        return;
      }
      if (!selfUpdate) {
        response.status(409).json({
          error: 'Self-rollback is disabled. Run `vuesp-hub update rollback` while the service is stopped.',
          code: 'SELF_UPDATE_DISABLED',
        });
        return;
      }
      const to = typeof (request.body as { to?: unknown } | undefined)?.to === 'string'
        ? (request.body as { to: string }).to
        : undefined;
      const result = await manager.rollback(to);
      response.json({ ...result, restartRequired: true });
    } catch (error) {
      next(error);
    }
  });

  return router;
};
