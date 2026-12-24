import { isRecordValue } from '@root/shared/device.ts';

const tileId = (item: unknown): string | undefined => {
  if (!isRecordValue(item)) return undefined;
  if (typeof item.id !== 'string') return undefined;
  const id = item.id.trim();
  return id ? id : undefined;
};

export const findDuplicateTileIds = (items: ReadonlyArray<unknown>): string[] => {
  const counts = new Map<string, number>();

  for (const item of items) {
    const id = tileId(item);
    if (id === undefined) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  return [...counts.entries()].filter(([, count]) => count > 1).map(([id]) => id);
};
