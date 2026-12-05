import { app, safeStorage } from 'electron';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { createDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';
import { openWithRecoveryAsync } from '@server/shared/storage/recovery.ts';
import { errorMessage } from '@root/shared/errors.ts';
import type { ISecretProvider } from '@shared/secrets/secretProvider.ts';

let repositoryPromise: ReturnType<typeof createDeviceRepository> | undefined;

export const secretProvider: ISecretProvider = {
  encrypt(value) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure credential storage is unavailable. Configure an OS keyring before saving device credentials.');
    }
    return safeStorage.encryptString(value).toString('base64');
  },
  decrypt(value) {
    if (!safeStorage.isEncryptionAvailable()) {
      throw new Error('Secure credential storage is unavailable. Configure an OS keyring to access saved device credentials.');
    }
    return safeStorage.decryptString(Buffer.from(value, 'base64'));
  },
};

export const getDeviceModel = () => {
  if (!repositoryPromise) {
    const databasePath = path.join(app.getPath('userData'), 'vuesp.sqlite');
    mkdirSync(path.dirname(databasePath), { recursive: true });
    repositoryPromise = openWithRecoveryAsync(
      databasePath,
      () => createDeviceRepository({ databasePath, secretProvider }),
      (moved, error) => {
        console.warn(`Device registry was corrupted (${errorMessage(error)}); moved ${moved.join(', ')} aside`);
      },
    ).catch(error => {
      repositoryPromise = undefined;
      throw error;
    });
  }
  return repositoryPromise;
};

export const closeDeviceModel = async () => {
  const repository = await repositoryPromise;
  repository?.close();
  repositoryPromise = undefined;
};
