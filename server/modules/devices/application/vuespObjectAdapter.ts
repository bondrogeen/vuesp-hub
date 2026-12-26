import type { DeviceRuntime } from '@core/application/deviceRuntime.ts';
import { ObjectRegistry, entityFromTile } from '@core/application/objectRegistry.ts';
import type { IDeviceConnectionRecord } from '@root/shared/device.ts';
import { resolveTilesSafe } from '@root/shared/dashboardTiles.ts';
import type { IDashboardItem, IResolvedDashboardItem } from 'vuesp-dashboard-core';

interface IListEntry {
  id?: number;
  uuid?: string;
  ip: string;
  name: string;
  list?: unknown[];
  enums?: Record<string, Record<string, number>>;
}

interface IDeviceEvent {
  event?: string;
  id?: string | number;
  uuid?: string;
  ip?: string;
}

const COALESCE_MS = 100;
/** A device that answered within this window is online. */
const ONLINE_WITHIN_MS = 5_000;
/** After this much silence the device is considered offline. */
const OFFLINE_AFTER_MS = 15_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const dallasAddress = (data: Record<string, unknown>): string => {
  const address = data.address;
  if (!Array.isArray(address)) return String(address ?? '');
  return address
    .map(value => typeof value === 'number' && value < 16 ? `0${value.toString(16)}` : Number(value).toString(16))
    .join('');
};

/** Mirrors the web store: dashboard args use lower-case collections. */
export const normalizeState = (state: Record<string, unknown>): Record<string, unknown> => {
  const main: Record<string, unknown> = { ports: {}, dallas: {}, slots: {}, ...state };
  const ports = main.ports as Record<string, unknown>;
  const dallas = main.dallas as Record<string, unknown>;
  const slots = main.slots as Record<string, unknown>;

  for (const [key, value] of Object.entries(state)) {
    const name = key.toLowerCase();
    if (name === 'port' && isRecord(value)) {
      ports[String(value.gpio ?? 0)] = value;
    } else if (name === 'dallas' && isRecord(value)) {
      dallas[dallasAddress(value)] = value;
    } else if (name === 'message' && isRecord(value)) {
      slots[String(value.index ?? 0)] = value;
    } else {
      main[name] = value;
    }
  }
  return main;
};

/**
 * Bridges device transport events into the normalized ObjectRegistry.
 * Coalescing is intentionally local and bounded; a full ingest pipeline will
 * replace it in the next step.
 */
export interface IVuespObjectAdapterOptions {
  onChange?: (entityId: string) => void;
}

export const attachVuespObjects = (
  runtime: DeviceRuntime<IDeviceConnectionRecord>,
  registry = new ObjectRegistry(),
  { onChange }: IVuespObjectAdapterOptions = {},
): { registry: ObjectRegistry; detach: () => void } => {
  const online = new Map<string, boolean>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const dirtyPaths = new Map<string, Set<string>>();
  const ownedDeviceIds = new Set<string>();

  const changedPath = (payload: IDeviceEvent): string | null => {
    const key = String((payload as IDeviceEvent & { key?: unknown }).key ?? '').toUpperCase();
    const data = (payload as IDeviceEvent & { data?: Record<string, unknown> }).data;
    if (!data) return null;
    if (key === 'DEVICE') return 'device';
    if (key === 'INFO') return 'info';
    if (key === 'PORT' && Number.isInteger(data.gpio)) return `ports.${String(data.gpio)}`;
    if (key === 'DALLAS' && Array.isArray(data.address)) {
      const address = data.address
        .map(value => typeof value === 'number' && value < 16 ? `0${value.toString(16)}` : Number(value).toString(16))
        .join('');
      return `dallas.${address}`;
    }
    return null;
  };

  const pathMatches = (arg: string, path: string): boolean =>
    arg === path || arg.startsWith(`${path}.`) || path.startsWith(`${arg}.`);

  const dirtyTiles = (items: IDashboardItem[], paths: Set<string>): IDashboardItem[] =>
    items.filter(item => item.args.some(arg => [...paths].some(path => pathMatches(arg, path))));

  const findEntry = (payload: IDeviceEvent): IListEntry | null => {
    const list = runtime.getList() as IListEntry[];
    return list.find(entry =>
      (payload.uuid && entry.uuid === payload.uuid)
      || (payload.ip && entry.ip === payload.ip)
      || (payload.id !== undefined && entry.id === Number(payload.id)),
    ) ?? null;
  };

  const sync = (deviceId: string, entry: IListEntry, isOnline: boolean, paths?: Set<string>): void => {
    try {
      const state = normalizeState(runtime.getState(entry.ip) ?? {});
      const items = (entry.list ?? []) as IDashboardItem[];
      const source = paths?.size ? dirtyTiles(items, paths) : items;
      const tiles = resolveTilesSafe(source, state, entry.enums);
      const seen = new Set<string>();
      const entities = tiles
        .filter((tile: IResolvedDashboardItem) => {
          if (seen.has(tile.id)) return false;
          seen.add(tile.id);
          return true;
        })
        .map((tile: IResolvedDashboardItem) => entityFromTile(tile, { deviceId, online: isOnline }));
      registry.upsertDevice({
        deviceId,
        ...(entry.id === undefined ? {} : { legacyId: entry.id }),
        source: 'vuesp',
        name: entry.name,
        ip: entry.ip,
        online: isOnline,
      });
      if (paths?.size) registry.upsertEntities(deviceId, entities);
      else registry.syncEntities(deviceId, entities);
      ownedDeviceIds.add(deviceId);
    } catch {
      // A broken dashboard must not take down the device transport.
    }
  };

  const schedule = (payload: IDeviceEvent, immediate = false): void => {
    const entry = findEntry(payload);
    if (!entry) return;
    const deviceId = String(entry.uuid ?? entry.id ?? entry.ip);
    const isOnline = online.get(deviceId) ?? false;
    const existing = timers.get(deviceId);
    if (existing) clearTimeout(existing);
    if (payload.event === 'open') dirtyPaths.delete(deviceId);
    const path = changedPath(payload);
    if (path) {
      const set = dirtyPaths.get(deviceId) ?? new Set<string>();
      set.add(path);
      dirtyPaths.set(deviceId, set);
    }
    if (immediate) {
      timers.delete(deviceId);
      sync(deviceId, entry, isOnline);
      dirtyPaths.delete(deviceId);
      return;
    }
    timers.set(deviceId, setTimeout(() => {
      timers.delete(deviceId);
      const paths = dirtyPaths.get(deviceId);
      dirtyPaths.delete(deviceId);
      sync(deviceId, entry, online.get(deviceId) ?? false, paths);
    }, COALESCE_MS));
  };

  const pingDelta = (payload: IDeviceEvent): number | null => {
    if (payload.event !== 'ping') return null;
    const data = (payload as IDeviceEvent & { data?: unknown }).data;
    if (!isRecord(data)) return null;
    const delta = data.delta;
    return typeof delta === 'number' && Number.isFinite(delta) ? delta : null;
  };

  const onData = (payload: IDeviceEvent): void => {
    if (payload.event === 'voice-text' || payload.event === 'voice-audio') return;
    const entry = findEntry(payload);
    if (!entry) return;
    const deviceId = String(entry.uuid ?? entry.id ?? entry.ip);
    const previous = online.get(deviceId);
    const isKnown = registry.getDevice(deviceId) !== null;

    let next = previous ?? false;
    if (payload.event === 'open' || payload.event === 'message') next = true;
    if (payload.event === 'close' || payload.event === 'error') next = false;
    const delta = pingDelta(payload);
    if (delta !== null) {
      // Ping carries `now - lastMessageAt`, so it doubles as a liveness signal
      // even before INFO/protocol are available.
      if (delta <= ONLINE_WITHIN_MS) next = true;
      else if (delta > OFFLINE_AFTER_MS) next = false;
    }
    online.set(deviceId, next);

    if (payload.event === 'list') {
      schedule(payload, true);
      return;
    }
    if (payload.event === 'close' || payload.event === 'error') {
      schedule(payload, true);
      return;
    }
    if (payload.event === 'open' || payload.event === 'message') {
      schedule(payload);
      return;
    }
    // Create the registry entry on the first ping/init even when the device
    // never reaches `open` (for example, a missing struct in default.json).
    if (payload.event === 'init' || payload.event === 'ready' || payload.event === 'compatibility-warning' || previous !== next || !isKnown) {
      schedule(payload, true);
    }
  };

  const onStatus = (running: unknown): void => {
    if (running !== true) return;
    let list: IListEntry[];
    try {
      list = runtime.getList() as IListEntry[];
    } catch {
      return;
    }
    const active = new Set(list.map(entry => String(entry.uuid ?? entry.id ?? entry.ip)));
    for (const deviceId of [...ownedDeviceIds]) {
      if (active.has(deviceId)) continue;
      registry.removeDevice(deviceId);
      ownedDeviceIds.delete(deviceId);
    }
  };

  runtime.on('data', onData);
  runtime.on('status', onStatus);
  const unsubscribe = registry.subscribe(change => {
    if (change.type === 'entity') onChange?.(`${change.deviceId}/${change.entityKey}`);
  });

  return {
    registry,
    detach: () => {
      runtime.off('data', onData);
      runtime.off('status', onStatus);
      unsubscribe();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      dirtyPaths.clear();
    },
  };
};
