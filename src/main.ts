import { app } from 'electron';
import Store from 'electron-store';
import started from 'electron-squirrel-startup';
import { existsSync } from 'node:fs';
import path from 'node:path';

import { createHub } from '@server/app/host.ts';
import { createAuthService } from '@server/modules/auth/application/authService.ts';
import { createJsonAccessRepository } from '@server/modules/access/infrastructure/jsonAccessRepository.ts';
import { closeDeviceModel, getDeviceModel, secretProvider } from './adapters/deviceModel.ts';
import storeModel from './adapters/storeModel.ts';
import { setAutoStart } from './autostart.ts';
import { HubEngine } from './engine.ts';
import { createTray, type ITrayController } from './tray.ts';

interface IDesktopSettings {
  tray?: {
    autostartInitialized?: boolean;
  };
  update?: {
    manifestUrl?: string;
    publicKey?: string;
  };
}

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 8888;
const SHUTDOWN_TIMEOUT_MS = 5000;

const appPath = app.getAppPath();
const buildDirectory = path.join(app.isPackaged ? `${appPath}.unpacked` : appPath, '.vite', 'build');
const scriptRunnerPath = path.join(buildDirectory, 'script-runner.cjs');
const dataDirectory = app.getPath('userData');
const webDirectory = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(appPath, 'dist', 'web');
const cloudUrl = process.env.VUESP_CLOUD_URL?.trim();
const cloudToken = process.env.VUESP_CLOUD_TOKEN?.trim();
const host = process.env.VUESP_HOST?.trim() || DEFAULT_HOST;

const parsePort = (value: string | undefined): number => {
  if (!value) return DEFAULT_PORT;
  const port = Number(value);
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_PORT;
};
const port = parsePort(process.env.VUESP_PORT?.trim());

const createHubInstance = () => {
  if (!existsSync(path.join(webDirectory, 'index.html'))) {
    throw new Error('web UI не собран: выполните npm run build:hub');
  }
  return createHub({
    staticDirectory: webDirectory,
    getDeviceModel,
    closeDeviceModel,
    storeModel,
    serialSettingsStore: new Store<Record<string, unknown>>(),
    voiceSettingsStore: new Store<Record<string, unknown>>({ name: 'voice' }),
    voiceProfilesStore: new Store<Record<string, unknown>>({ name: 'voice-profiles' }),
    scriptRunnerPath,
    auth: createAuthService({ dataDirectory }),
    access: createJsonAccessRepository({ dataDirectory }),
    dataDirectory,
    secretProvider,
    moduleRunnerPath: path.join(buildDirectory, 'module-runner.cjs'),
    modulesDirectory: path.join(dataDirectory, 'modules'),
    modulesCatalogUrl: process.env.VUESP_MODULES_CATALOG?.trim() || 'https://modules.vuesp.ru/catalog.json',
    onDesktopUpdateInstalled: () => {
      app.relaunch();
      app.quit();
    },
    telemetry: cloudUrl && cloudToken
      ? { url: cloudUrl, token: cloudToken, hubName: process.env.VUESP_CLOUD_HUB_NAME?.trim() || undefined, dataDirectory }
      : undefined,
    host,
    port,
  });
};

const engine = new HubEngine({
  createHub: createHubInstance,
  host,
  port,
  stopTimeoutMs: SHUTDOWN_TIMEOUT_MS,
});

let trayController: ITrayController | undefined;
let allowQuit = false;
let quitting = false;
let shutdownPromise: Promise<void> | undefined;
let signalCount = 0;

const configureDesktopUpdateEnvironment = (): void => {
  process.env.VUESP_VERSION ||= app.getVersion();
  process.env.VUESP_DESKTOP = '1';
  process.env.VUESP_RELEASE_ROOT ||= path.join(dataDirectory, 'releases');
  // Desktop packages are updated by the OS package manager, never by self-update.
  delete process.env.VUESP_ALLOW_SELF_UPDATE;
  try {
    const settings = new Store<IDesktopSettings>({ name: 'settings' });
    const updateSettings = settings.get('update');
    const manifestUrl = typeof updateSettings?.manifestUrl === 'string' ? updateSettings.manifestUrl.trim() : '';
    const publicKey = typeof updateSettings?.publicKey === 'string' ? updateSettings.publicKey.trim() : '';
    if (!process.env.VUESP_UPDATE_MANIFEST_URL?.trim() && manifestUrl) {
      process.env.VUESP_UPDATE_MANIFEST_URL = manifestUrl;
    }
    if (!process.env.VUESP_UPDATE_PUBLIC_KEY?.trim() && publicKey) {
      process.env.VUESP_UPDATE_PUBLIC_KEY = publicKey;
    }
  } catch (error) {
    console.error('Failed to read update settings:', error);
  }
  if (!process.env.VUESP_UPDATE_MANIFEST_URL?.trim()) {
    const manifestTemplate = __VUESP_UPDATE_MANIFEST_TEMPLATE__.trim();
    if (manifestTemplate) {
      const platform = process.platform === 'win32' ? 'win32' : process.platform === 'darwin' ? 'darwin' : 'linux';
      const arch = process.arch === 'arm64' ? 'arm64' : process.arch === 'x64' ? 'x64' : process.arch;
      process.env.VUESP_UPDATE_MANIFEST_URL = manifestTemplate
        .replaceAll('__PLATFORM__', platform)
        .replaceAll('__ARCH__', arch);
    }
  }
  if (!process.env.VUESP_UPDATE_PUBLIC_KEY?.trim()) {
    const embeddedPublicKey = __VUESP_UPDATE_PUBLIC_KEY__.trim();
    if (embeddedPublicKey) process.env.VUESP_UPDATE_PUBLIC_KEY = embeddedPublicKey;
  }
};

const ensureAutoStartInitialized = (): void => {
  try {
    const settings = new Store<IDesktopSettings>({ name: 'settings' });
    const traySettings = settings.get('tray') ?? {};
    if (traySettings.autostartInitialized) return;
    setAutoStart(true);
    settings.set('tray', { ...traySettings, autostartInitialized: true });
  } catch (error) {
    console.error('Failed to initialize autostart:', error);
  }
};

const stopEngineWithTimeout = (): Promise<void> =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IHub shutdown timed out')), SHUTDOWN_TIMEOUT_MS);
    engine.stop().then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      error => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });

const shutdown = (): Promise<void> => {
  quitting = true;
  shutdownPromise ??= stopEngineWithTimeout();
  return shutdownPromise;
};

const quitWithShutdown = (): void => {
  if (allowQuit) return;
  void shutdown().then(
    () => {
      allowQuit = true;
      app.quit();
    },
    error => {
      // Never trap the user in an unclosable process: force exit even if a
      // device socket or worker did not shut down cleanly.
      console.error('Application shutdown failed:', error);
      allowQuit = true;
      app.exit(0);
    },
  );
};

const handleSignal = (signal: NodeJS.Signals): void => {
  signalCount += 1;
  if (signalCount > 1 || allowQuit) {
    console.error(`Received ${signal} again, forcing exit`);
    app.exit(1);
    return;
  }
  console.log(`Received ${signal}, shutting down...`);
  quitWithShutdown();
};

if (started) {
  app.quit();
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (process.platform === 'win32') app.setAppUserModelId('com.vuesp.hub');

  app.on('second-instance', () => {
    trayController?.refresh();
  });

  app.on('window-all-closed', () => {
    // Background tray app: closing windows must not stop the hub.
  });

  app.on('before-quit', event => {
    if (allowQuit) return;
    event.preventDefault();
    if (quitting) return;
    quitWithShutdown();
  });

  process.on('SIGINT', () => handleSignal('SIGINT'));
  process.on('SIGTERM', () => handleSignal('SIGTERM'));

  void app
    .whenReady()
    .then(() => {
      app.dock?.hide();
      configureDesktopUpdateEnvironment();
      ensureAutoStartInitialized();
      trayController = createTray({
        engine,
        onQuit: () => {
          app.quit();
        },
      });
      void engine.start();
      app.on('activate', () => {
        trayController?.openWebInterface();
      });
    })
    .catch(error => {
      console.error('Application startup failed:', error);
      app.quit();
    });
}
