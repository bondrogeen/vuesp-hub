import dgram from 'node:dgram';
import path from 'node:path';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';

import type { DeviceRuntime } from '@core/application/deviceRuntime.ts';
import type Core from '@core/core.ts';
import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import type { ActionService } from '@core/application/actionService.ts';
import type { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import type { IHistoryStore } from '@core/application/historyStore.ts';
import type { AutomationEngine } from '@server/modules/automations/application/automationEngine.ts';
import type { ScriptRuntime } from '@core/application/scriptRuntime.ts';
import type { BackupService } from '@server/modules/backup/application/backupService.ts';
import { applySecurityHeaders } from '@server/shared/security/securityHeaders.ts';
import type { AuditLog } from '@server/modules/audit/application/auditLog.ts';
import type { UpdateManager } from '@server/modules/update/application/updateManager.ts';
import type { AdapterManager } from '@server/modules/adapters/application/adapterManager.ts';
import type { PhoneAdapter } from '@server/modules/adapters/application/phoneAdapter.ts';
import { attachPhoneSocket, type IPhoneSocketHandle } from '@server/modules/adapters/sockets/phoneSocket.ts';
import { isPhoneSocketPath } from '@root/shared/phone.ts';
import type { IAuthService } from '@server/modules/auth/application/authService.ts';
import { requireAuth, requirePasswordChanged, requireSameOrigin, socketAuth } from '@server/modules/auth/api/middleware.ts';
import { createAuthRouter } from '@server/modules/auth/api/authRoutes.ts';
import { createModuleProxyRouter } from '@server/modules/modules/api/moduleProxyRoutes.ts';
import { MODULE_FRAME_CSP, MODULE_FRAME_HTML, MODULE_FRAME_PATH } from '@server/module-host/frame.ts';
import { createRouter } from './router.ts';
import type { ICloudService } from '@server/modules/cloud/application/cloudService.ts';
import type { IDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';
import type { DeviceDiscovery } from '@server/modules/devices/application/deviceDiscovery.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';
import type { IAccessRepository } from '@server/modules/access/infrastructure/jsonAccessRepository.ts';
import { createAccessRouter } from '@server/modules/access/api/accessRoutes.ts';
import { socketDevice } from '@server/modules/devices/sockets/device.ts';
import { socketSerial } from '@server/modules/serial/sockets/serial.ts';
import { createMobileRouter } from '@server/modules/mobile/api/mobileRoutes.ts';
import { createVoiceRouter } from '@server/modules/voice/routes.ts';
import { attachVoiceWebSocket, type IVoiceWebSocketProxy } from '@server/modules/voice/wsProxy.ts';
import { createVoiceDeviceBridge, type IVoiceDeviceBridge } from '@server/modules/voice/deviceBridge.ts';
import { createVoiceSettings, type IVoiceSettingsBackend } from '@server/modules/voice/settings.ts';
import { createVoiceModelManager } from '@server/modules/voice/modelManager.ts';
import { ensureBaseVoiceModels } from '@server/modules/voice/baseModels.ts';
import { getLocalVoiceRuntime } from '@server/modules/voice/localRuntime.ts';
import { createVoiceProviders, type TVoiceProvidersFactory } from '@server/modules/voice/providers.ts';
import { createVoiceProfilesStore, type IVoiceProfilesBackend } from '@server/modules/voice/profilesStore.ts';
import { createVoiceSessionRegistry } from '@server/modules/voice/sessionRegistry.ts';
import { createVoiceTraceStore } from '@server/modules/voice/trace.ts';
import { createVoiceDeps } from '@server/modules/voice/routes.ts';
import type { TModuleHost } from '@server/module-host/moduleHost.ts';
import type { TModuleCatalog } from '@server/modules/modules/application/moduleCatalog.ts';

const defaultPort = 8888;
const defaultHost = '127.0.0.1';

export const VOICE_LAB_JSON_LIMIT = '15mb';

export const isInvalidJsonError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { status?: unknown; type?: unknown };
  if (candidate.status !== 400) return false;
  return candidate.type === 'entity.parse.failed' || error instanceof SyntaxError;
};

export const isPayloadTooLargeError = (error: unknown): boolean => {
  if (typeof error !== 'object' || error === null) return false;
  const candidate = error as { status?: unknown; type?: unknown };
  return candidate.status === 413 || candidate.type === 'entity.too.large';
};

export const createJsonBodyParser = () => {
  const jsonDefault = express.json();
  const jsonLab = express.json({ limit: VOICE_LAB_JSON_LIMIT });
  return (request: Request, response: Response, next: NextFunction): void => {
    const parser = request.path.startsWith('/api/v1/voice/lab/') ? jsonLab : jsonDefault;
    parser(request, response, next);
  };
};

interface ISettingsStore {
  get<T>(key: string, defaultValue?: T): T | undefined;
  set(key: string, value: unknown): void;
}

interface ServerOptions {
  staticDirectory?: string;
  deviceRuntime: DeviceRuntime<unknown>;
  getDeviceModel: () => Promise<IDeviceRepository>;
  deviceDiscovery?: DeviceDiscovery;
  storeModel: TStoreModelFactory;
  serialSettingsStore: ISettingsStore;
  voiceSettingsStore?: IVoiceSettingsBackend;
  voiceProfilesStore?: IVoiceProfilesBackend;
  dataDirectory?: string;
  auth?: IAuthService;
  access?: IAccessRepository;
  cloud?: ICloudService;
  moduleHost?: TModuleHost;
  moduleCatalog?: TModuleCatalog;
  core?: Core;
  objects?: ObjectRegistry;
  actions?: ActionService;
  logical?: LogicalService;
  history?: IHistoryStore;
  automation?: AutomationEngine;
  scripts?: ScriptRuntime;
  backup?: BackupService;
  audit?: AuditLog;
  update?: UpdateManager;
  adapters?: AdapterManager;
  phoneAdapter?: PhoneAdapter;
  onDesktopUpdateInstalled?: () => void;
  host?: string;
  port?: number;
}

export const server = ({
  staticDirectory,
  deviceRuntime,
  getDeviceModel,
  deviceDiscovery,
  storeModel,
  serialSettingsStore,
  voiceSettingsStore,
  voiceProfilesStore,
  dataDirectory,
  auth,
  access,
  cloud,
  moduleHost,
  moduleCatalog,
  core,
  objects,
  actions,
  logical,
  history,
  automation,
  scripts,
  backup,
  audit,
  update,
  adapters,
  phoneAdapter,
  onDesktopUpdateInstalled,
  host = defaultHost,
  port = defaultPort,
}: ServerOptions) => {
  let httpServer: ReturnType<typeof createServer> | undefined;
  let ioDevice: Server | undefined;
  let ioSerial: Server | undefined;
  let phoneSocket: IPhoneSocketHandle | undefined;
  let detachDeviceSocket: (() => void) | undefined;
  let voiceProxy: IVoiceWebSocketProxy | undefined;
  let voiceDeviceBridge: IVoiceDeviceBridge | undefined;
  let voiceReloadTimer: ReturnType<typeof setTimeout> | undefined;
  let beaconSocket: ReturnType<typeof dgram.createSocket> | undefined;
  let beaconTimer: ReturnType<typeof setInterval> | undefined;
  const voiceSettings = createVoiceSettings(voiceSettingsStore ? { store: voiceSettingsStore } : {});
  const voiceModelManager = createVoiceModelManager({ dataDirectory, settings: voiceSettings });
  const triggerBaseVoiceModels = (): void => {
    // In-memory voice settings are used by tests and embedded scenarios; only
    // a persistent hub installation auto-provisions base models.
    if (!voiceSettingsStore) return;
    void ensureBaseVoiceModels({ settings: voiceSettings, manager: voiceModelManager }).catch(error => {
      console.warn('Base voice model check failed:', error);
    });
  };
  const localVoice = getLocalVoiceRuntime({ ...(dataDirectory ? { dataDirectory } : {}) });
  const voiceProviders: TVoiceProvidersFactory = settings => createVoiceProviders(settings, { localVoice });
  const voiceProfiles = createVoiceProfilesStore({
    ...(voiceProfilesStore ? { store: voiceProfilesStore } : {}),
    defaultSettings: () => voiceSettings.get(),
  });
  const voiceSessions = createVoiceSessionRegistry();
  const voiceTrace = createVoiceTraceStore();
  const voiceDeps = objects && actions
    ? createVoiceDeps({ objects, actions, storeModel, ...(logical ? { logical } : {}) })
    : undefined;
  const voiceOptions = {
    settings: voiceSettings,
    profilesStore: voiceProfiles,
    sessions: voiceSessions,
    trace: voiceTrace,
    providers: voiceProviders,
    ...(voiceDeps ? { deps: voiceDeps } : {}),
  };
  if (voiceDeps) {
    // Attach to the runtime before host start() so `/esp` open and voice
    // frames are observed by the bridge.
    voiceDeviceBridge = createVoiceDeviceBridge({ runtime: deviceRuntime, voice: voiceOptions });
  }
  const scheduleVoiceReload = (): void => {
    if (voiceReloadTimer) clearTimeout(voiceReloadTimer);
    voiceReloadTimer = setTimeout(() => {
      voiceReloadTimer = undefined;
      try {
        voiceDeviceBridge?.reload();
      } catch (error) {
        console.error('Voice device bridge reload failed:', error);
      }
      try {
        voiceProxy?.reload();
      } catch (error) {
        console.error('Voice proxy reload failed:', error);
      }
      triggerBaseVoiceModels();
    }, 50);
    voiceReloadTimer.unref?.();
  };

  const createExpress = async () => {
    await getDeviceModel();
    const app = express();

    app.use((_request, response, next) => {
      applySecurityHeaders((name, value) => response.setHeader(name, value));
      next();
    });
    app.use(createJsonBodyParser());
    if (moduleHost) {
      app.get(MODULE_FRAME_PATH, (_request: Request, response: Response) => {
        response.setHeader('Content-Security-Policy', MODULE_FRAME_CSP);
        response.setHeader('Content-Type', 'text/html; charset=utf-8');
        response.setHeader('Cache-Control', 'no-store');
        response.send(MODULE_FRAME_HTML);
      });
    }

    app.get('/healthz', (_request: Request, response: Response) => {
      response.json({ status: core?.getHealth().status ?? 'unknown' });
    });
    if (staticDirectory) {
      app.use(express.static(staticDirectory, {
        setHeaders(response, filePath) {
          if (path.extname(filePath).toLowerCase() === '.html') {
            response.setHeader('Cache-Control', 'no-cache');
            return;
          }
          const relative = path.relative(staticDirectory, filePath).split(path.sep).join('/');
          if (relative.startsWith('assets/')) {
            response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }));
    }

    if (moduleHost) {
      // Module UI bundles are static ESM entries served from the installed
      // package. Public routes use /modules/<group>/<slug>/web/* and never
      // expose the module's server or data directories.
      app.use('/modules', async (request: Request, response: Response, next: NextFunction) => {
        const resolved = await moduleHost.resolve(`/modules${request.path}`);
        if (!resolved) return next();
        // Module UI runs in an opaque-origin iframe; its ES modules and assets
        // are public code, so cross-origin loading is allowed.
        response.setHeader('Access-Control-Allow-Origin', '*');

        const { info, relative } = resolved;
        const web = info.manifest.web;
        const entry = typeof web === 'string' ? web : web?.entry;
        if (!entry) return next();

        const webRoot = path.dirname(entry);
        const innerPath = path.posix.normalize(decodeURIComponent(relative).replace(/^\/+/, ''));
        if (!innerPath.startsWith(`${webRoot}/`)) return next();

        const filePath = path.resolve(info.directory, innerPath);
        const allowedRoot = path.resolve(info.directory, webRoot);
        if (!filePath.startsWith(`${allowedRoot}${path.sep}`)) {
          response.status(403).json({ error: 'Forbidden' });
          return;
        }
        const relativeToWeb = innerPath.slice(webRoot.length + 1);
        response.sendFile(relativeToWeb, { root: allowedRoot }, error => {
          if (error && !response.headersSent) response.status(404).end();
        });
      });
    }

    httpServer = createServer(app);
    // Cross-origin WebSocket upgrades are not used by the hub itself.
    // Socket.IO must not destroy unrelated upgrade paths such as /ws/voice.
    voiceProxy = attachVoiceWebSocket(httpServer, {
      ...(auth ? { auth } : {}),
      voice: voiceOptions,
    });
    const socketOptions = { cors: { origin: '*', methods: ['GET', 'POST'] }, destroyUpgrade: false };
    ioDevice = new Server(httpServer, { path: '/ws/device/', ...socketOptions });
    ioSerial = new Server(httpServer, { path: '/ws/serial/', ...socketOptions });

    if (auth) {
      ioDevice.use(socketAuth(auth));
      ioSerial.use(socketAuth(auth));
    }

    if (phoneAdapter && cloud) {
      phoneSocket = attachPhoneSocket(httpServer, phoneAdapter, {
        verifyToken: token => Boolean(cloud.verifyMobileToken(token)),
      });
    }

    httpServer.on('upgrade', (request, socket, head) => {
      const url = request.url ?? '/';
      const pathname = url.split('?')[0] ?? '/';
      if (pathname.startsWith('/modules/')) {
        if (!moduleHost) {
          socket.destroy();
          return;
        }
        const host = moduleHost;
        void host.resolve(pathname).then(resolved => {
          if (!resolved) {
            socket.destroy();
            return;
          }
          host.upgrade(resolved.info.manifest.id, request, socket, head, resolved.base);
        }).catch(error => {
          console.error('Module upgrade failed:', error);
          socket.destroy();
        });
        return;
      }
      // Socket.IO and the voice proxy handle their own paths; anything else
      // is not a valid upgrade and must not keep a socket open.
      if (
        !pathname.startsWith('/ws/device/')
        && !pathname.startsWith('/ws/serial/')
        && pathname !== '/ws/voice'
        && pathname !== '/ws/voice/'
        && !isPhoneSocketPath(pathname)
      ) socket.destroy();
    });

    if (moduleHost) {
      // Backward-compatible API alias while Alisa/Smart Home move to the Yandex module.
      app.use('/api/v1/alisa/music/stream', (request, response) => {
        moduleHost.proxy('vuesp-hub.yandex', request, response, '/api/v1');
      });
      const alisaAlias = (request: Request, response: Response): void => {
        const user = (request as Request & { auth?: { id?: number; username?: string; role?: string } }).auth;
        if (user?.id !== undefined) request.headers['x-vuesp-user-id'] = String(user.id);
        if (user?.username) request.headers['x-vuesp-username'] = user.username;
        if (user?.role) request.headers['x-vuesp-role'] = user.role;
        moduleHost.proxy('vuesp-hub.yandex', request, response, '/api/v1');
      };
      app.use(
        '/api/v1/alisa',
        ...(auth ? [requireAuth(auth), requirePasswordChanged] : []),
        alisaAlias
      );
    }

    const apiRouter = createRouter({
      getDeviceModel,
      deviceDiscovery,
      storeModel,
      auth,
      cloud,
      moduleHost,
      moduleCatalog,
      core,
      objects,
      actions,
      logical,
      voiceSettings,
      voiceModels: voiceModelManager,
      voiceProviders,
      ...(voiceDeps ? { voiceDeps } : {}),
      localVoice,
      voiceProfiles,
      voiceSessions,
      voiceTrace,
      dataDirectory,
      history,
      automation,
      scripts,
      backup,
      audit,
      update,
      adapters,
      ...(onDesktopUpdateInstalled ? { onDesktopUpdateInstalled } : {}),
      onVoiceReload: scheduleVoiceReload,
    });
    // Mobile LAN access has its own long-lived token and must be mounted
    // before the admin-session middleware for /api/v1.
    if (cloud) app.use('/api/v1/mobile', createMobileRouter({ cloud, objects, actions, storeModel }));
    // Module UI proxy runs before the hub session check: module pages use a
    // short-lived token scoped to their own module id.
    if (moduleHost) app.use('/api/v1/modules', createModuleProxyRouter({ moduleHost, auth }));
    // Voice MCP has its own Bearer token (or requires an explicit
    // VUESP_VOICE_ALLOW_OPEN=1) and is called by external Assist clients,
    // not by a browser session.
    if (objects && actions) app.use('/api/v1/voice', createVoiceRouter({ objects, actions, storeModel, ...(logical ? { logical } : {}) }));
    if (auth) {
      // One guard chain for every authenticated surface: Origin check, session
      // (cookie or Bearer), then the password-change gate.
      const sessionGuard = [requireSameOrigin, requireAuth(auth), requirePasswordChanged];
      app.use('/api/v1/auth', createAuthRouter(auth));
      if (access) app.use('/api/v1/access', sessionGuard, createAccessRouter(access, auth));
      app.use('/api/v1', sessionGuard, apiRouter);
    } else {
      app.use('/api/v1', apiRouter);
    }

    app.use('/api', (_request: Request, response: Response) => {
      response.status(404).json({ error: 'Not found' });
    });

    if (staticDirectory) {
      const sendHtml = (response: Response, file: string, next: NextFunction): void => {
        response.setHeader('Cache-Control', 'no-cache');
        response.sendFile(file, { root: staticDirectory }, error => {
          if (error) next();
        });
      };
      app.get('/display/preview/', (_request, response, next) => {
        response.setHeader('Cache-Control', 'no-cache');
        response.sendFile('display/preview.html', { root: staticDirectory }, error => {
          if (error) next();
        });
      });
      app.get('/display/:id/', (request, response, next) => {
        if (path.extname(request.path)) return next();
        response.setHeader('Cache-Control', 'no-cache');
        response.sendFile('display/index.html', { root: staticDirectory }, error => {
          if (error) next();
        });
      });
      app.use((request, response, next) => {
        if (request.method !== 'GET' || request.path.startsWith('/api/') || request.path.startsWith('/ws/')) {
          return next();
        }
        const segments = request.path.split('/').filter(Boolean);
        const isModuleSpaRoute = segments[0] === 'modules' && segments.length > 0 && segments.length <= 3 && !segments.includes('web');
        const isSpaRoute = request.path.endsWith('/') || isModuleSpaRoute;
        if (request.path.startsWith('/assets/') || (path.extname(request.path) && !isSpaRoute)) {
          response.status(404).type('text/plain').send('Not found');
          return;
        }
        sendHtml(response, 'index.html', next);
      });
    }

    app.use((error: unknown, request: Request, response: Response, next: NextFunction) => {
      if (response.headersSent) {
        next(error);
        return;
      }
      if (isPayloadTooLargeError(error)) {
        response.status(413).json({ error: 'Payload too large' });
        return;
      }
      if (isInvalidJsonError(error)) {
        response.status(400).json({ error: 'Invalid JSON' });
        return;
      }

      console.error(`${request.method} ${request.originalUrl} failed:`, error);
      response.status(500).json({ error: 'Internal server error' });
    });

    detachDeviceSocket = socketDevice(ioDevice, deviceRuntime, objects);
    socketSerial(ioSerial, serialSettingsStore);

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        httpServer?.off('listening', onListening);
        reject(error);
      };
      const onListening = () => {
        httpServer?.off('error', onError);
        console.log(`Server started on http://${host}:${port}`);
        resolve();
      };
      httpServer?.once('error', onError);
      httpServer?.once('listening', onListening);
      httpServer?.listen(port, host);
    });

    triggerBaseVoiceModels();

    if (cloud) {
      const socket = dgram.createSocket('udp4');
      beaconSocket = socket;
      socket.on('error', error => {
        console.warn(`IHub beacon stopped: ${error.message}`);
      });
      socket.bind(() => {
        try {
          socket.setBroadcast(true);
        } catch {
          // Some platforms disallow UDP broadcast; the app then falls back to cloud.
        }
        const announce = () => {
          const status = cloud.status();
          const hubId = status.hubId || cloud.localHubId;
          if (!hubId) return;
          const payload = Buffer.from(
            JSON.stringify({
              type: 'vuesp-hub',
              hubId,
              name: status.name ?? 'Vuesp Hub',
              port,
              version: 1,
            })
          );
          socket.send(payload, 12346, '255.255.255.255', () => {
            // Discovery is best-effort.
          });
        };
        announce();
        beaconTimer = setInterval(announce, 5000);
        beaconTimer.unref?.();
      });
    }
  };

  const closeSocketServer = (io?: Server) =>
    new Promise<void>(resolve => {
      if (!io) return resolve();
      io.disconnectSockets(true);
      io.close(() => resolve());
    });

  const closeExpress = async () => {
    if (voiceReloadTimer) clearTimeout(voiceReloadTimer);
    voiceReloadTimer = undefined;
    if (beaconTimer) clearInterval(beaconTimer);
    beaconTimer = undefined;
    if (beaconSocket) {
      try {
        beaconSocket.close();
      } catch {
        // Ignore a socket that is already closed.
      }
    }
    beaconSocket = undefined;
    detachDeviceSocket?.();
    detachDeviceSocket = undefined;
    voiceProxy?.close();
    voiceProxy = undefined;
    voiceDeviceBridge?.close();
    voiceDeviceBridge = undefined;
    await localVoice.shutdown();
    if (phoneSocket) {
      try {
        await phoneSocket.close();
      } catch {
        // Ignore a socket server that is already closed.
      }
      phoneSocket = undefined;
    }

    await Promise.all([closeSocketServer(ioDevice), closeSocketServer(ioSerial)]);
    ioDevice = undefined;
    ioSerial = undefined;

    if (httpServer) {
      httpServer.closeAllConnections?.();
      httpServer.closeIdleConnections?.();
      if (httpServer.listening) {
        await new Promise<void>((resolve, reject) => {
          httpServer?.close(error => error ? reject(error) : resolve());
        });
      }
      httpServer = undefined;
    }
  };

  return {
    createExpress,
    closeExpress,
  };
};
