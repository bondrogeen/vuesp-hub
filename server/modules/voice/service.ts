import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';
import type { LogicalService } from '@server/modules/logical/application/logicalService.ts';
import type { ILogicalDeviceView, ILogicalRawTarget } from '@server/modules/logical/domain/types.ts';

import { mapLogicalDevicesToEntities, mapSnapshotToEntities, type IHaEntity } from './mapping.ts';
import { buildSystemEntities, collectSystemInfo } from './systemEntities.ts';

export interface IVoiceCatalogOptions {
  objects: ObjectRegistry;
  storeModel: TStoreModelFactory;
  logical?: LogicalService;
}

/**
 * Builds the live Home Assistant-style catalog from the hub object registry,
 * room assignments and the current values of every entity.
 */
export const createVoiceCatalog = ({ objects, storeModel, logical }: IVoiceCatalogOptions) => async (): Promise<IHaEntity[]> => {
  const [areas, assignments, logicalDevices, consumedTargets] = await Promise.all([
    storeModel('areas').getAll(),
    storeModel('areaAssignments').getAll(),
    logical ? logical.listForVoice() : Promise.resolve<ILogicalDeviceView[]>([]),
    logical ? logical.consumedRawTargets() : Promise.resolve<ILogicalRawTarget[]>([]),
  ]);

  const areaNames = new Map<number, string>();
  for (const area of areas) {
    if (typeof area.id === 'number' && typeof area.name === 'string' && area.name.trim()) {
      areaNames.set(area.id, area.name.trim());
    }
  }

  const areaByDevice: Record<string, string> = {};
  for (const assignment of assignments) {
    if (typeof assignment.targetId !== 'string') continue;
    const rawAreaId = assignment.areaId;
    const areaId = typeof rawAreaId === 'number'
      ? rawAreaId
      : typeof rawAreaId === 'string' && rawAreaId.trim()
        ? Number(rawAreaId)
        : Number.NaN;
    if (!Number.isInteger(areaId)) continue;
    const name = areaNames.get(areaId);
    if (name) areaByDevice[assignment.targetId] = name;
  }

  const consumed = new Set(consumedTargets.map(target => `${target.deviceId}\u0000${target.entityKey}`));
  const snapshot = objects.snapshotView();
  const rawSnapshot = logical || consumed.size
    ? {
        devices: snapshot.devices
          .filter(device => !logical || !(
            !device.online
            && (
              device.source === 'vuesp'
              || device.entities.some(entity => /^device\.output\.\d+$/.test(entity.key))
            )
          ))
          .map(device => ({
            ...device,
            entities: consumed.size
              ? device.entities.filter(entity => !consumed.has(`${device.deviceId}\u0000${entity.key}`))
              : device.entities,
          })),
      }
    : snapshot;
  const baseEntities = [
    ...mapLogicalDevicesToEntities(logicalDevices),
    ...mapSnapshotToEntities(rawSnapshot, areaByDevice),
  ];
  const systemInfo = collectSystemInfo({
    devicesCount: snapshot.devices.length,
    entitiesCount: baseEntities.length,
  });
  return [
    ...buildSystemEntities(systemInfo),
    ...baseEntities,
  ];
};
