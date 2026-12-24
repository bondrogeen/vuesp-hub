import { isRecordValue } from '@root/shared/device.ts';
import type { IDeviceListItem } from '@/types';

const nonEmptyName = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const name = value.trim();
  return name ? name : undefined;
};

const snapshotName = (snapshot: Record<string, unknown> | undefined): string | undefined => {
  const info = snapshot?.info;
  return isRecordValue(info) ? nonEmptyName(info.name) : undefined;
};

const listName = (hex: string, list: ReadonlyArray<IDeviceListItem>): string | undefined => {
  const numericId = Number.parseInt(hex, 16);
  if (!Number.isSafeInteger(numericId)) return undefined;
  const item = list.find(entry => entry.legacyId === numericId || entry.id === numericId);
  return item ? nonEmptyName(item.name) : undefined;
};

export const buildDeviceLabels = (
  snapshots: Record<string, Record<string, unknown>>,
  list: ReadonlyArray<IDeviceListItem>,
): Record<string, string> => {
  const labels: Record<string, string> = {};
  for (const hex of Object.keys(snapshots)) {
    const name = snapshotName(snapshots[hex]) ?? listName(hex, list);
    labels[`devices.${hex}`] = name ? `${hex} (${name})` : hex;
  }
  return labels;
};
