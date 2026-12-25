import type { IEntity } from '@core/application/objectRegistry.ts';
import type { ILogicalDeviceView } from '@server/modules/logical/domain/types.ts';

export type THaDomain =
  | 'light'
  | 'switch'
  | 'sensor'
  | 'binary_sensor'
  | 'cover'
  | 'valve'
  | 'climate'
  | 'vacuum'
  | 'fan'
  | 'humidifier'
  | 'media_player';

export type THaAttributeValue = string | number | boolean | null | Array<string | number>;

export interface IVoiceSnapshotDevice {
  deviceId: string;
  name: string;
  online: boolean;
  entities: IEntity[];
}

export interface IVoiceSnapshot {
  devices: IVoiceSnapshotDevice[];
}

export interface IHaWriteTarget {
  deviceId: string;
  entityKey: string;
  logicalId?: string;
  capability?: string;
  kind: 'bool' | 'number' | 'enum';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  openValue?: string;
  closeValue?: string;
}

export interface IHaEntity {
  id: string;
  objectId: string;
  name: string;
  domain: THaDomain;
  area: string;
  deviceId: string;
  sourceKey: string;
  logicalId?: string;
  capability?: string;
  state: string;
  attributes: Record<string, THaAttributeValue>;
  write?: IHaWriteTarget;
  position?: IHaWriteTarget;
}

interface INumericRange {
  min: number;
  max: number;
  step: number;
}

interface IEnumMapping {
  openValue: string;
  closeValue: string;
}

interface IMapContext {
  area: string;
  consumed: Set<string>;
  usedNames: Map<THaDomain, Set<string>>;
  usedIds: Set<string>;
  entities: IHaEntity[];
}

const DEFAULT_MIN = 0;
const DEFAULT_MAX = 100;

const LIGHT_ICON = /(bulb|lamp|light)/i;
const LIGHT_TEXT = /(свет|освещ|ламп|люстр|торшер|ночник|подсветк|light|lamp|bulb)/i;
const SOCKET_ICON = /(socket|plug)/i;
const COVER_TEXT = /(curtain|blind|shade|window|gate|garage|shut|штор|жалюз|ролет|рольстав|окн|ворот|гараж|занавес)/i;
const VALVE_TEXT = /(valve|клапан|кран|faucet)/i;
const GATE_TEXT = /(gate|garage|ворот|гараж)/i;
const BLIND_TEXT = /(blind|shade|жалюз|ролет|рольстав)/i;
const HUMIDITY_TEXT = /(влажн|humidity)/i;
const BATTERY_TEXT = /(battery|батар|заряд|charge)/i;
const TEMPERATURE_TEXT = /(snow|therm|температур|темп|градус|°c|℃|temp)/i;
const OPEN_TOKENS = ['open', 'opened', 'on', 'true', '1', 'откр', 'открыт', 'включ', 'поднят'];
const CLOSE_TOKENS = ['close', 'closed', 'off', 'false', '0', 'закр', 'закрыт', 'выключ', 'опущ'];
const TECHNICAL_NAME = /^(?:(?:device|ports?|output|input|dallas|gpio|slot|channel|relay|pwm|dimmer|switch|button|info|sensor|value)[._\-\s]*\d*|[a-z0-9_]+(?:[.\-][a-z0-9_]+)+)$/i;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const displayText = (entity: IEntity): string => {
  const display = entity.get?.display;
  if (typeof display === 'string') return display;
  if (typeof display === 'number' && Number.isFinite(display)) return String(display);
  return '';
};

const entityText = (entity: IEntity): string =>
  [entity.name, entity.key, entity.icon ?? '', displayText(entity), entity.set?.constraints?.unit ?? '']
    .join(' ')
    .toLowerCase();

const isWritable = (entity: IEntity): boolean =>
  Boolean(entity.set) && !entity.set?.constraints?.disabled;

const isNumericTile = (entity: IEntity): boolean =>
  entity.type === 'dimmer'
  || entity.type === 'number'
  || (entity.type !== 'button' && entity.entityType === 'number');

const isSelectTile = (entity: IEntity): boolean =>
  entity.type === 'list'
  || entity.entityType === 'select'
  || Boolean(entity.set?.constraints?.items?.length);

const isMeaningfulName = (entity: IEntity): boolean => {
  const name = entity.name.trim();
  if (!name || name === entity.key) return false;
  return !TECHNICAL_NAME.test(name);
};

const slug = (value: string): string => {
  const normalized = value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return normalized || 'entity';
};

const toNumber = (value: unknown): number | undefined => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const text = value.trim().replace(',', '.');
    if (!text) return undefined;
    const parsed = Number.parseFloat(text);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
};

const toBoolean = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value !== 0 : undefined;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['1', 'true', 'on', 'yes', 'open', 'opened', 'вкл', 'да', 'открыт'].includes(text)) return true;
    if (['0', 'false', 'off', 'no', 'closed', 'close', 'выкл', 'нет', 'закрыт'].includes(text)) return false;
  }
  return undefined;
};

const truthy = (value: unknown): boolean => toBoolean(value) ?? Boolean(value);

const rangeOf = (entity: IEntity): INumericRange => {
  const constraints = entity.set?.constraints;
  const min = typeof constraints?.min === 'number' && Number.isFinite(constraints.min) ? constraints.min : DEFAULT_MIN;
  const max = typeof constraints?.max === 'number' && Number.isFinite(constraints.max) && constraints.max > min
    ? constraints.max
    : Math.max(DEFAULT_MAX, min + 1);
  const step = typeof constraints?.step === 'number' && Number.isFinite(constraints.step) && constraints.step > 0
    ? constraints.step
    : 1;
  return { min, max, step };
};

const rangeFromTarget = (target: IHaWriteTarget): INumericRange => {
  const min = typeof target.min === 'number' && Number.isFinite(target.min) ? target.min : DEFAULT_MIN;
  const max = typeof target.max === 'number' && Number.isFinite(target.max) && target.max > min
    ? target.max
    : Math.max(DEFAULT_MAX, min + 1);
  const step = typeof target.step === 'number' && Number.isFinite(target.step) && target.step > 0 ? target.step : 1;
  return { min, max, step };
};

const rawToPercent = (raw: unknown, range: INumericRange): number => {
  if (typeof raw === 'boolean') return raw ? 100 : 0;
  const numeric = toNumber(raw);
  if (numeric === undefined || !Number.isFinite(numeric)) return 0;
  if (numeric <= 0) return 0;
  const percent = ((numeric - range.min) / (range.max - range.min)) * 100;
  if (!Number.isFinite(percent)) return 0;
  return Math.max(1, Math.min(100, Math.round(percent)));
};

const percentToNumber = (percent: number, range: INumericRange): number => {
  if (percent <= 0) return 0;
  const raw = range.min + (percent / 100) * (range.max - range.min);
  const snapped = range.step > 0
    ? Math.round((raw - range.min) / range.step) * range.step + range.min
    : raw;
  const clamped = Math.max(range.min, Math.min(range.max, snapped));
  return Math.round(clamped * 1e6) / 1e6;
};

const writeTarget = (
  entity: IEntity,
  kind: IHaWriteTarget['kind'],
  extra: Partial<Omit<IHaWriteTarget, 'deviceId' | 'entityKey' | 'kind'>> = {},
): IHaWriteTarget => ({
  deviceId: entity.deviceId,
  entityKey: entity.key,
  kind,
  ...extra,
});

const hasToken = (text: string, token: string): boolean =>
  token.length <= 1 ? text === token : text === token || text.includes(token);

const findOpenCloseItems = (items: Array<{ name: string; value: string }> | undefined): IEnumMapping | undefined => {
  if (!items?.length) return undefined;
  const find = (tokens: string[]): string | undefined => {
    for (const item of items) {
      const value = item.value.trim();
      const name = item.name.trim();
      const candidates = [value.toLowerCase(), name.toLowerCase()];
      if (tokens.some(token => candidates.some(candidate => hasToken(candidate, token)))) return value;
    }
    return undefined;
  };
  const openValue = find(OPEN_TOKENS);
  const closeValue = find(CLOSE_TOKENS);
  if (openValue === undefined || closeValue === undefined || openValue === closeValue) return undefined;
  return { openValue, closeValue };
};

const enumIsOpen = (value: unknown, mapping: IEnumMapping): boolean => {
  if (typeof value === 'boolean') return value;
  const sample = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!sample) return false;
  if (sample === mapping.openValue.trim().toLowerCase()) return true;
  if (sample === mapping.closeValue.trim().toLowerCase()) return false;
  if (OPEN_TOKENS.some(token => hasToken(sample, token))) return true;
  if (CLOSE_TOKENS.some(token => hasToken(sample, token))) return false;
  const boolean = toBoolean(value);
  return boolean ?? false;
};

const coverDeviceClass = (text: string): string => {
  if (GATE_TEXT.test(text)) return 'gate';
  if (BLIND_TEXT.test(text)) return 'window_blind';
  return 'curtain';
};

const uniqueName = (
  domain: THaDomain,
  base: string,
  hint: string,
  usedNames: Map<THaDomain, Set<string>>,
): string => {
  const set = usedNames.get(domain) ?? new Set<string>();
  usedNames.set(domain, set);
  const cleaned = base.trim() || 'Entity';
  const reserve = (candidate: string): string => {
    set.add(candidate.toLowerCase());
    return candidate;
  };
  if (!set.has(cleaned.toLowerCase())) return reserve(cleaned);
  const withHint = `${cleaned} (${hint})`;
  if (!set.has(withHint.toLowerCase())) return reserve(withHint);
  let index = 2;
  while (set.has(`${withHint} ${index}`.toLowerCase())) index += 1;
  return reserve(`${withHint} ${index}`);
};

const uniqueLogicalEntityId = (
  domain: THaDomain,
  base: string,
  usedIds: Set<string>,
): { id: string; objectId: string } => {
  let objectId = base;
  let id = `${domain}.${objectId}`;
  let index = 2;
  while (usedIds.has(id)) {
    objectId = `${base}_${index}`;
    id = `${domain}.${objectId}`;
    index += 1;
  }
  usedIds.add(id);
  return { id, objectId };
};

const uniqueEntityId = (
  domain: THaDomain,
  deviceId: string,
  entityKey: string,
  usedIds: Set<string>,
): { id: string; objectId: string } => {
  const base = `${slug(deviceId)}_${slug(entityKey)}`;
  let objectId = base;
  let id = `${domain}.${objectId}`;
  let index = 2;
  while (usedIds.has(id)) {
    objectId = `${base}_${index}`;
    id = `${domain}.${objectId}`;
    index += 1;
  }
  usedIds.add(id);
  return { id, objectId };
};

const emitEntity = (
  context: IMapContext,
  device: IVoiceSnapshotDevice,
  source: IEntity,
  payload: {
    domain: THaDomain;
    state: string;
    attributes: Record<string, THaAttributeValue>;
    write?: IHaWriteTarget;
    position?: IHaWriteTarget;
    consume?: string[];
  },
): IHaEntity => {
  const fallbackName = device.name.trim() || device.deviceId;
  const baseName = isMeaningfulName(source) ? source.name.trim() : fallbackName;
  const name = uniqueName(payload.domain, baseName, source.key, context.usedNames);
  const { id, objectId } = uniqueEntityId(payload.domain, device.deviceId, source.key, context.usedIds);
  const entity: IHaEntity = {
    id,
    objectId,
    name,
    domain: payload.domain,
    area: context.area,
    deviceId: device.deviceId,
    sourceKey: source.key,
    state: payload.state,
    attributes: payload.attributes,
    ...(payload.write ? { write: payload.write } : {}),
    ...(payload.position ? { position: payload.position } : {}),
  };
  context.entities.push(entity);
  context.consumed.add(source.key);
  for (const key of payload.consume ?? []) context.consumed.add(key);
  return entity;
};

const findPositionSibling = (
  cover: IEntity,
  device: IVoiceSnapshotDevice,
  consumed: Set<string>,
): IEntity | undefined => {
  const family = cover.key.includes('.') ? cover.key.split('.')[0] : cover.key;
  const coverIcon = cover.icon?.toLowerCase() ?? '';
  const coverText = entityText(cover);
  const candidates = device.entities.filter(entity => {
    if (entity.key === cover.key || consumed.has(entity.key)) return false;
    if (!isWritable(entity) || !isNumericTile(entity)) return false;
    const constraints = entity.set?.constraints;
    const min = typeof constraints?.min === 'number' ? constraints.min : DEFAULT_MIN;
    const max = typeof constraints?.max === 'number' ? constraints.max : DEFAULT_MAX;
    return min >= 0 && max <= 100;
  });
  if (!candidates.length) return undefined;
  const scored = candidates
    .map(entity => {
      const text = entityText(entity);
      let score = 0;
      if (COVER_TEXT.test(text) || VALVE_TEXT.test(text) || /(position|позиц|откр|open)/i.test(text)) score += 2;
      if (coverIcon && entity.icon?.toLowerCase() === coverIcon) score += 2;
      if (family && entity.key.startsWith(`${family}.`)) score += 1;
      if (LIGHT_TEXT.test(text) && !COVER_TEXT.test(coverText)) score -= 1;
      return { entity, score };
    })
    .filter(item => item.score > 0)
    .sort((left, right) => right.score - left.score);
  return scored[0]?.entity;
};

const mapCoverOrValve = (
  context: IMapContext,
  device: IVoiceSnapshotDevice,
  entity: IEntity,
  positionSource?: IEntity,
): IHaEntity => {
  const text = entityText(entity);
  const isValve = VALVE_TEXT.test(text);
  const domain: THaDomain = isValve ? 'valve' : 'cover';
  const numericSource = isNumericTile(entity) ? entity : positionSource;
  const enumMapping = isNumericTile(entity) ? undefined : findOpenCloseItems(entity.set?.constraints?.items);
  const positionTarget = numericSource
    ? (() => {
        const sourceRange = rangeOf(numericSource);
        return writeTarget(numericSource, 'number', {
          min: sourceRange.min,
          max: sourceRange.max,
          step: sourceRange.step,
        });
      })()
    : undefined;
  const write = enumMapping
    ? writeTarget(entity, 'enum', {
        openValue: enumMapping.openValue,
        closeValue: enumMapping.closeValue,
      })
    : undefined;

  let positionPct: number | undefined;
  if (numericSource && numericSource.get?.value !== undefined) {
    positionPct = rawToPercent(numericSource.get?.value, rangeOf(numericSource));
  }
  if (positionPct === undefined) {
    const open = enumMapping ? enumIsOpen(entity.get?.value, enumMapping) : false;
    positionPct = open ? 100 : 0;
  }
  const open = positionPct > 0;
  const attributes: Record<string, THaAttributeValue> =
    domain === 'cover'
      ? {
          current_position: String(positionPct),
          device_class: coverDeviceClass(text),
        }
      : {};
  return emitEntity(context, device, entity, {
    domain,
    state: open ? 'open' : 'closed',
    attributes,
    ...(write ? { write } : {}),
    ...(positionTarget ? { position: positionTarget } : {}),
    consume: numericSource && numericSource.key !== entity.key ? [numericSource.key] : [],
  });
};

const mapLight = (context: IMapContext, device: IVoiceSnapshotDevice, entity: IEntity): IHaEntity => {
  const isDimmer = entity.type === 'dimmer'
    || entity.type === 'number'
    || (entity.type !== 'button' && entity.entityType === 'number');
  if (isDimmer) {
    const range = rangeOf(entity);
    const percent = rawToPercent(entity.get?.value, range);
    const on = percent > 0;
    const attributes: Record<string, THaAttributeValue> = on
      ? {
          brightness: String(Math.round((percent * 255) / 100)),
          brightness_pct: String(percent),
        }
      : { brightness: null };
    return emitEntity(context, device, entity, {
      domain: 'light',
      state: on ? 'on' : 'off',
      attributes,
      write: writeTarget(entity, 'number', { min: range.min, max: range.max, step: range.step }),
    });
  }
  const on = truthy(entity.get?.value);
  return emitEntity(context, device, entity, {
    domain: 'light',
    state: on ? 'on' : 'off',
    attributes: on
      ? { brightness: '255', brightness_pct: '100' }
      : { brightness: null },
    write: writeTarget(entity, 'bool'),
  });
};

const mapSwitch = (context: IMapContext, device: IVoiceSnapshotDevice, entity: IEntity): IHaEntity => {
  const on = truthy(entity.get?.value);
  return emitEntity(context, device, entity, {
    domain: 'switch',
    state: on ? 'on' : 'off',
    attributes: {},
    write: writeTarget(entity, 'bool'),
  });
};

const binarySensorClass = (text: string): string | undefined => {
  if (/(дым|smoke)/i.test(text)) return 'smoke';
  if (/(газ|gas)/i.test(text)) return 'gas';
  if (/(протеч|потоп|leak|moisture)/i.test(text)) return 'moisture';
  if (/(двер|door)/i.test(text)) return 'door';
  if (/(движен|motion|pir|присутств)/i.test(text)) return 'motion';
  return undefined;
};

const mapSensor = (context: IMapContext, device: IVoiceSnapshotDevice, entity: IEntity): IHaEntity | undefined => {
  const text = entityText(entity);
  const value = entity.get?.value;
  const numeric = toNumber(value);
  if (numeric !== undefined) {
    if (HUMIDITY_TEXT.test(text) || (text.includes('%') && !BATTERY_TEXT.test(text))) {
      return emitEntity(context, device, entity, {
        domain: 'sensor',
        state: String(numeric),
        attributes: {
          unit_of_measurement: '%',
          device_class: 'humidity',
        },
      });
    }
    if (TEMPERATURE_TEXT.test(text)) {
      return emitEntity(context, device, entity, {
        domain: 'sensor',
        state: String(numeric),
        attributes: {
          unit_of_measurement: '°C',
          device_class: 'temperature',
        },
      });
    }
  }
  const binaryClass = binarySensorClass(text);
  if (!binaryClass) return undefined;
  const boolean = toBoolean(value);
  if (boolean === undefined) return undefined;
  return emitEntity(context, device, entity, {
    domain: 'binary_sensor',
    state: boolean ? 'on' : 'off',
    attributes: { device_class: binaryClass },
  });
};

const logicalSensorState = (value: unknown): string => {
  if (value === undefined || value === null) return 'unknown';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'unknown';
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

/**
 * Maps logical devices to the Home Assistant entity shape. Writable on/off
 * capabilities become lights when their name, aliases or icon mention a light
 * and switches otherwise; read-only on/off becomes a binary sensor.
 */
const hasLogicalWriteBinding = (device: ILogicalDeviceView, capabilityKey: string): boolean =>
  device.bindings.some(binding =>
    binding.capabilityKey === capabilityKey
    && (binding.direction === 'write' || binding.direction === 'both'),
  );

const logicalIsLight = (device: ILogicalDeviceView): boolean => {
  const text = [device.name, ...device.aliases].join(' ');
  return LIGHT_ICON.test(device.icon ?? '') || LIGHT_TEXT.test(text);
};

export const mapLogicalDevicesToEntities = (devices: readonly ILogicalDeviceView[]): IHaEntity[] => {
  const mapped: IHaEntity[] = [];
  const usedNames = new Map<THaDomain, Set<string>>();
  const usedIds = new Set<string>();

  for (const device of devices) {
    if (device.expose.ha === false) continue;
    const baseId = slug(device.logicalId);
    const deviceName = device.name.trim() || device.logicalId;
    const area = device.area ?? '';
    const deviceId = device.parentDeviceId ?? device.logicalId;
    const aliases: Record<string, THaAttributeValue> = device.aliases.length
      ? { aliases: [...device.aliases] }
      : {};
    for (const capability of device.capabilities) {
      const objectIdBase = capability.key === 'power' || device.capabilities.length === 1
        ? baseId
        : `${baseId}_${slug(capability.key)}`;
      const capabilityState = device.state?.[capability.key];
      if (capability.type === 'on_off') {
        const writable = capability.access === 'rw' && hasLogicalWriteBinding(device, capability.key);
        const domain: THaDomain = writable
          ? (logicalIsLight(device) ? 'light' : 'switch')
          : 'binary_sensor';
        const { id, objectId } = uniqueLogicalEntityId(domain, objectIdBase, usedIds);
        const name = uniqueName(domain, deviceName, capability.key, usedNames);
        const on = truthy(capabilityState?.value);
        const write: IHaWriteTarget | undefined = writable
          ? {
              deviceId,
              entityKey: capability.key,
              logicalId: device.logicalId,
              capability: capability.key,
              kind: 'bool',
            }
          : undefined;
        mapped.push({
          id,
          objectId,
          name,
          domain,
          area,
          deviceId,
          sourceKey: capability.key,
          logicalId: device.logicalId,
          capability: capability.key,
          state: on ? 'on' : 'off',
          attributes: aliases,
          ...(write ? { write } : {}),
        });
        continue;
      }
      if (capability.access !== 'r') continue;
      if (
        capability.type !== 'sensor'
        && capability.type !== 'number'
        && capability.type !== 'enum'
        && capability.type !== 'text'
        && capability.type !== 'color'
      ) continue;
      const domain: THaDomain = 'sensor';
      const { id, objectId } = uniqueLogicalEntityId(domain, objectIdBase, usedIds);
      const name = uniqueName(domain, deviceName, capability.key, usedNames);
      const attributes: Record<string, THaAttributeValue> = { ...aliases };
      if (capability.unit) attributes.unit_of_measurement = capability.unit;
      mapped.push({
        id,
        objectId,
        name,
        domain,
        area,
        deviceId,
        sourceKey: capability.key,
        logicalId: device.logicalId,
        capability: capability.key,
        state: logicalSensorState(capabilityState?.value),
        attributes,
      });
    }
  }

  return mapped;
};

/**
 * Maps the hub object snapshot to the Home Assistant entity shape used by the
 * Assist MCP dialect. The rules are deliberately heuristic:
 *
 * - lights: writable button/dimmer/number tiles whose icon or name mentions a
 *   light; dimmers expose brightness 0..100 scaled from the tile constraints;
 * - switches: every other writable boolean switch/button (sockets, relays);
 * - sensors: read-only info/sensor tiles with temperature or humidity hints;
 * - binary sensors: read-only boolean-like tiles named/iconed door, motion,
 *   smoke, gas or leak;
 * - covers/valves: select tiles with open/close items or curtain/blind/window/
 *   gate/valve hints, optionally paired with a writable numeric 0..100 sibling
 *   as the position, or numeric cover tiles directly;
 * - climate/vacuum/fan/humidifier/media_player are intentionally left empty
 *   until Vuesp entities expose reliable markers for them.
 */
export const mapSnapshotToEntities = (
  snapshot: IVoiceSnapshot,
  areaByDevice: Readonly<Record<string, string>>,
): IHaEntity[] => {
  const mapped: IHaEntity[] = [];

  for (const device of snapshot.devices) {
    const context: IMapContext = {
      area: areaByDevice[device.deviceId] ?? '',
      consumed: new Set<string>(),
      usedNames: new Map<THaDomain, Set<string>>(),
      usedIds: new Set<string>(),
      entities: [],
    };

    // Select/list covers and valves first: they may claim a numeric sibling.
    for (const entity of device.entities) {
      if (context.consumed.has(entity.key) || !isWritable(entity) || !isSelectTile(entity)) continue;
      const text = entityText(entity);
      const enumMapping = findOpenCloseItems(entity.set?.constraints?.items);
      const valve = VALVE_TEXT.test(text);
      const cover = COVER_TEXT.test(text);
      if (!enumMapping && !valve && !cover) continue;
      const positionSource = findPositionSibling(entity, device, context.consumed);
      if (!enumMapping && !positionSource) continue;
      mapCoverOrValve(context, device, entity, positionSource);
    }

    // Writable numeric covers/valves without a select entity.
    for (const entity of device.entities) {
      if (context.consumed.has(entity.key) || !isWritable(entity) || !isNumericTile(entity)) continue;
      const text = entityText(entity);
      if (!COVER_TEXT.test(text) && !VALVE_TEXT.test(text)) continue;
      mapCoverOrValve(context, device, entity);
    }

    // Lights.
    for (const entity of device.entities) {
      if (context.consumed.has(entity.key) || !isWritable(entity)) continue;
      const text = entityText(entity);
      const icon = entity.icon ?? '';
      if (!LIGHT_ICON.test(icon) && !LIGHT_TEXT.test(text)) continue;
      if (!(entity.type === 'button' || entity.type === 'dimmer' || entity.type === 'number'
        || entity.entityType === 'switch' || entity.entityType === 'number')) continue;
      mapLight(context, device, entity);
    }

    // Every remaining controllable boolean switch/button becomes a switch.
    for (const entity of device.entities) {
      if (context.consumed.has(entity.key) || !isWritable(entity)) continue;
      const icon = entity.icon ?? '';
      const switchLike = entity.entityType === 'switch' || entity.type === 'button' || entity.type === 'switch' || SOCKET_ICON.test(icon);
      if (!switchLike) continue;
      mapSwitch(context, device, entity);
    }

    // Read-only sensors and binary sensors.
    for (const entity of device.entities) {
      if (context.consumed.has(entity.key) || isWritable(entity)) continue;
      if (!(entity.type === 'info' || entity.entityType === 'sensor')) continue;
      mapSensor(context, device, entity);
    }

    mapped.push(...context.entities);
  }

  return mapped;
};

export const isRecordValue = isRecord;

export const haRangeOf = rangeFromTarget;
export const haPercentToNumber = percentToNumber;
export const haRawToPercent = rawToPercent;
