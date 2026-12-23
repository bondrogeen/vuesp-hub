import type { ObjectRegistry } from '@core/application/objectRegistry.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

import { mapSnapshotToEntities, type IHaEntity } from './mapping.ts';

export interface IVoiceCatalogOptions {
  objects: ObjectRegistry;
  storeModel: TStoreModelFactory;
}

/**
 * Builds the live Home Assistant-style catalog from the hub object registry,
 * room assignments and the current values of every entity.
 */
export const createVoiceCatalog = ({ objects, storeModel }: IVoiceCatalogOptions) => async (): Promise<IHaEntity[]> => {
  const snapshot = objects.snapshotView();
  const [areas, assignments] = await Promise.all([
    storeModel('areas').getAll(),
    storeModel('areaAssignments').getAll(),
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

  return mapSnapshotToEntities(snapshot, areaByDevice);
};
