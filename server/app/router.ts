import express from 'express';

import { createUserRouter } from '@server/modules/users/api/userRoutes.ts';
import { createUserAdminRouter } from '@server/modules/users/api/userAdminRoutes.ts';
import { createVuespRouter } from '@server/modules/devices/api/vuespRoutes.ts';
import { createCloudRouter } from '@server/modules/cloud/api/cloudRoutes.ts';
import { createModuleRouter } from '@server/modules/modules/api/moduleRoutes.ts';
import { createSystemRouter } from '@server/modules/system/api/systemRoutes.ts';
import { createObjectRouter } from '@server/modules/objects/api/objectRoutes.ts';
import { createPanelsRouter } from '@server/modules/panels/api/panelRoutes.ts';
import { createAreasRouter } from '@server/modules/areas/api/areaRoutes.ts';
import { createActionsRouter } from '@server/modules/actions/api/actionRoutes.ts';
import { createLogicalRouter } from '@server/modules/logical/api/logicalRoutes.ts';
import { createHistoryRouter } from '@server/modules/history/api/historyRoutes.ts';
import { createNotificationsRouter, createRulesRouter, createScenesRouter } from '@server/modules/automations/api/automationRoutes.ts';
import { createScriptsRouter } from '@server/modules/scripts/api/scriptRoutes.ts';
import type { TModuleHost } from '@server/module-host/moduleHost.ts';
import type { TModuleCatalog } from '@server/modules/modules/application/moduleCatalog.ts';
import modbusRoutes from '@server/modules/serial/api/modbusRoutes.ts';
import type { IDeviceRepository } from '@server/modules/devices/infrastructure/deviceRepository.ts';
import type { DeviceDiscovery } from '@server/modules/devices/application/deviceDiscovery.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';
import type { IAuthService } from '@server/modules/auth/application/authService.ts';
import type { ICloudService } from '@server/modules/cloud/application/cloudService.ts';
import type Core from '@core/core.ts';
import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import type { ActionService } from '@core/application/actionService.ts';
import type { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import type { IHistoryStore } from '@core/application/historyStore.ts';
import type { AutomationEngine } from '@server/modules/automations/application/automationEngine.ts';
import type { ScriptRuntime } from '@core/application/scriptRuntime.ts';
import type { BackupService } from '@server/modules/backup/application/backupService.ts';
import type { AuditLog } from '@server/modules/audit/application/auditLog.ts';
import type { UpdateManager } from '@server/modules/update/application/updateManager.ts';
import type { AdapterManager } from '@server/modules/adapters/application/adapterManager.ts';
import { createAdapterRouter } from '@server/modules/adapters/api/adapterRoutes.ts';
import { createDashboardPreviewRouter } from '@server/modules/dashboardPreview/api/dashboardPreviewRoutes.ts';
import { createVoiceSettingsRouter } from '@server/modules/voice/settingsRoutes.ts';
import { createVoiceLabRouter } from '@server/modules/voice/labRoutes.ts';
import { createVoiceDeps } from '@server/modules/voice/routes.ts';
import type { IMcpDeps } from '@server/modules/voice/mcp.ts';
import { createVoiceModelRoutes } from '@server/modules/voice/modelRoutes.ts';
import { createVoiceModelManager, type IVoiceModelManager } from '@server/modules/voice/modelManager.ts';
import { createVoiceComponentRoutes } from '@server/modules/voice/componentRoutes.ts';
import { getPiperPhonemizeManager } from '@server/modules/voice/piperPhonemize.ts';
import { getLocalVoiceRuntime, type ILocalVoiceRuntime } from '@server/modules/voice/localRuntime.ts';
import { createVoiceProviders, type TVoiceProvidersFactory } from '@server/modules/voice/providers.ts';
import { resolveVoicePaths } from '@server/modules/voice/voicePaths.ts';
import { createVoiceProfilesRouter } from '@server/modules/voice/profileRoutes.ts';
import { createVoiceTraceRouter } from '@server/modules/voice/traceRoutes.ts';
import type { IVoiceTraceStore } from '@server/modules/voice/trace.ts';
import { createVoiceProfilesStore, type IVoiceProfilesStore } from '@server/modules/voice/profilesStore.ts';
import { createVoiceSessionRegistry, type IVoiceSessionRegistry } from '@server/modules/voice/sessionRegistry.ts';
import type { IVoiceSettingsFacade } from '@server/modules/voice/settings.ts';

export const createRouter = ({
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
  voiceModels,
  voiceProviders,
  voiceDeps,
  localVoice: localVoiceOption,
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
  onDesktopUpdateInstalled,
  onVoiceReload,
}: {
  getDeviceModel: () => Promise<IDeviceRepository>;
  deviceDiscovery?: DeviceDiscovery;
  storeModel: TStoreModelFactory;
  auth?: IAuthService;
  cloud?: ICloudService;
  moduleHost?: TModuleHost;
  moduleCatalog?: TModuleCatalog;
  core?: Core;
  objects?: ObjectRegistry;
  actions?: ActionService;
  logical?: LogicalService;
  voiceSettings?: IVoiceSettingsFacade;
  voiceModels?: IVoiceModelManager;
  voiceProviders?: TVoiceProvidersFactory;
  voiceDeps?: IMcpDeps;
  localVoice?: ILocalVoiceRuntime;
  voiceProfiles?: IVoiceProfilesStore;
  voiceSessions?: IVoiceSessionRegistry;
  voiceTrace?: IVoiceTraceStore;
  dataDirectory?: string;
  history?: IHistoryStore;
  automation?: AutomationEngine;
  scripts?: ScriptRuntime;
  backup?: BackupService;
  audit?: AuditLog;
  update?: UpdateManager;
  adapters?: AdapterManager;
  onDesktopUpdateInstalled?: () => void;
  onVoiceReload?: () => void;
}) => {
  const router = express.Router();

  router.use('/user', createUserRouter(storeModel));
  if (auth) router.use('/users', createUserAdminRouter(auth));
  router.use('/device', createVuespRouter(getDeviceModel, deviceDiscovery));
  if (cloud) router.use('/cloud', createCloudRouter(cloud));
  if (moduleHost) router.use('/modules', createModuleRouter({ moduleHost, auth, catalog: moduleCatalog }));
  if (core) {
    router.use('/system', createSystemRouter(
      core,
      backup,
      audit,
      update,
      onDesktopUpdateInstalled ? { onDesktopUpdateInstalled } : {},
    ));
  }
  if (objects) router.use('/objects', createObjectRouter(objects));
  if (adapters) router.use('/adapters', createAdapterRouter(adapters));
  router.use('/panels', createPanelsRouter(storeModel));
  router.use('/areas', createAreasRouter(storeModel));
  if (actions) router.use('/actions', createActionsRouter(actions, audit));
  if (logical) router.use('/logical', createLogicalRouter(logical));
  if (voiceTrace) router.use('/voice/trace', createVoiceTraceRouter({ store: voiceTrace }));
  if (voiceSettings) {
    const paths = resolveVoicePaths({ ...(dataDirectory ? { dataDirectory } : {}) });
    const localVoice = localVoiceOption ?? getLocalVoiceRuntime({ paths });
    const providers: TVoiceProvidersFactory = voiceProviders
      ?? (settings => createVoiceProviders(settings, { localVoice }));
    router.use('/voice/components', createVoiceComponentRoutes({
      piperPhonemize: getPiperPhonemizeManager({ paths }),
    }));
    router.use('/voice/settings', createVoiceSettingsRouter({
      settings: voiceSettings,
      providers,
      ...(onVoiceReload ? { onChange: onVoiceReload } : {}),
    }));
    const resolvedVoiceDeps = voiceDeps
      ?? (objects && actions
        ? createVoiceDeps({ objects, actions, storeModel, ...(logical ? { logical } : {}) })
        : undefined);
    router.use('/voice/lab', createVoiceLabRouter({
      settings: voiceSettings,
      providers,
      localVoice,
      ...(resolvedVoiceDeps ? { deps: resolvedVoiceDeps } : {}),
    }));
    const manager = voiceModels ?? createVoiceModelManager({ dataDirectory, settings: voiceSettings });
    router.use('/voice/models', createVoiceModelRoutes({ manager }));
    const profiles = voiceProfiles
      ?? createVoiceProfilesStore({ defaultSettings: () => voiceSettings.get() });
    const sessions = voiceSessions ?? createVoiceSessionRegistry();
    router.use('/voice', createVoiceProfilesRouter({
      store: profiles,
      sessions,
      settings: voiceSettings,
      ...(onVoiceReload ? { onReload: onVoiceReload } : {}),
    }));
  }
  if (history) router.use('/history', createHistoryRouter(history));
  if (automation) {
    router.use('/automations', createRulesRouter(automation, storeModel));
    router.use('/scenes', createScenesRouter(automation, storeModel));
  }
  if (scripts) router.use('/scripts', createScriptsRouter(scripts, storeModel));
  router.use('/notifications', createNotificationsRouter(storeModel));
  router.use('/dashboard-preview', createDashboardPreviewRouter(storeModel));
  router.use('/modbus', modbusRoutes);

  return router;
};
