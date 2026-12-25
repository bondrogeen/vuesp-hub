import { randomUUID } from 'node:crypto';

import { LogicalValidationError } from '@server/modules/logical/domain/logicalErrors.ts';
import type {
  ILogicalBinding,
  ILogicalCapability,
  ILogicalCapabilityItem,
  ILogicalDevice,
  ILogicalExpose,
  TLogicalBindingDirection,
  TLogicalBindingProvider,
  TLogicalCapabilityAccess,
  TLogicalCapabilityType,
  TLogicalDeviceSource,
} from '@server/modules/logical/domain/types.ts';

const CAPABILITY_TYPES: readonly TLogicalCapabilityType[] = ['on_off', 'number', 'enum', 'color', 'text', 'sensor'];
const CAPABILITY_ACCESS: readonly TLogicalCapabilityAccess[] = ['r', 'rw'];
const BINDING_DIRECTIONS: readonly TLogicalBindingDirection[] = ['read', 'write', 'both'];
const BINDING_PROVIDERS: readonly TLogicalBindingProvider[] = ['vuesp', 'adapter'];
const DEVICE_SOURCES: readonly TLogicalDeviceSource[] = ['vuesp', 'manual'];

export interface ILogicalParseOptions {
  hasEntity?: (deviceId: string, entityKey: string) => boolean;
}

export type TLogicalValueNormalization =
  | { ok: true; value: unknown }
  | { ok: false; code: 'invalid_value' | 'read_only'; message: string };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const has = (value: Record<string, unknown>, key: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, key);

const requireString = (value: unknown, field: string, maxLength = 256): string => {
  if (typeof value !== 'string') throw new LogicalValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) throw new LogicalValidationError(`${field} must not be empty`);
  if (trimmed.length > maxLength) throw new LogicalValidationError(`${field} is too long`);
  return trimmed;
};

const optionalString = (value: unknown, field: string, maxLength = 256): string | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new LogicalValidationError(`${field} must be a string`);
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > maxLength) throw new LogicalValidationError(`${field} is too long`);
  return trimmed;
};

const optionalNumber = (value: unknown, field: string): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new LogicalValidationError(`${field} must be a finite number`);
  }
  return value;
};

const parseItems = (value: unknown, field: string): ILogicalCapabilityItem[] => {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LogicalValidationError(`${field} must be a non-empty array`);
  }
  const seen = new Set<string>();
  return value.map((raw, index) => {
    if (!isRecord(raw)) throw new LogicalValidationError(`${field}[${index}] must be an object`);
    const name = requireString(raw.name, `${field}[${index}].name`, 128);
    const itemValue = requireString(raw.value, `${field}[${index}].value`, 128);
    if (seen.has(itemValue)) throw new LogicalValidationError(`${field} has duplicate value: ${itemValue}`);
    seen.add(itemValue);
    return { name, value: itemValue };
  });
};

const parseCapabilities = (value: unknown): ILogicalCapability[] => {
  if (!Array.isArray(value) || value.length === 0) {
    throw new LogicalValidationError('capabilities must be a non-empty array');
  }
  const seen = new Set<string>();
  return value.map((raw, index) => {
    if (!isRecord(raw)) throw new LogicalValidationError(`capabilities[${index}] must be an object`);
    const key = requireString(raw.key, `capabilities[${index}].key`, 128);
    if (seen.has(key)) throw new LogicalValidationError(`Duplicate capability key: ${key}`);
    seen.add(key);
    const name = requireString(raw.name, `capabilities[${index}].name`, 128);
    if (typeof raw.type !== 'string' || !(CAPABILITY_TYPES as readonly string[]).includes(raw.type)) {
      throw new LogicalValidationError(`capabilities[${index}].type is invalid`);
    }
    const type = raw.type as TLogicalCapabilityType;
    if (typeof raw.access !== 'string' || !(CAPABILITY_ACCESS as readonly string[]).includes(raw.access)) {
      throw new LogicalValidationError(`capabilities[${index}].access must be "r" or "rw"`);
    }
    const access = raw.access as TLogicalCapabilityAccess;
    const min = optionalNumber(raw.min, `capabilities[${index}].min`);
    const max = optionalNumber(raw.max, `capabilities[${index}].max`);
    const step = optionalNumber(raw.step, `capabilities[${index}].step`);
    if (step !== undefined && step <= 0) {
      throw new LogicalValidationError(`capabilities[${index}].step must be greater than 0`);
    }
    if (min !== undefined && max !== undefined && min > max) {
      throw new LogicalValidationError(`capabilities[${index}].min must not exceed max`);
    }
    const unit = optionalString(raw.unit, `capabilities[${index}].unit`, 64);
    const items = has(raw, 'items') && raw.items !== undefined
      ? parseItems(raw.items, `capabilities[${index}].items`)
      : undefined;
    if (type === 'enum' && !items?.length) {
      throw new LogicalValidationError(`capabilities[${index}].items is required for enum`);
    }
    return {
      key,
      name,
      type,
      access,
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
      ...(step === undefined ? {} : { step }),
      ...(unit === undefined ? {} : { unit }),
      ...(items === undefined ? {} : { items }),
    };
  });
};

const parseBindings = (
  value: unknown,
  capabilityKeys: ReadonlySet<string>,
  options: ILogicalParseOptions,
): ILogicalBinding[] => {
  if (!Array.isArray(value)) throw new LogicalValidationError('bindings must be an array');
  const seenIds = new Set<string>();
  return value.map((raw, index) => {
    if (!isRecord(raw)) throw new LogicalValidationError(`bindings[${index}] must be an object`);
    const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : randomUUID();
    if (seenIds.has(id)) throw new LogicalValidationError(`Duplicate binding id: ${id}`);
    seenIds.add(id);
    const capabilityKey = requireString(raw.capabilityKey, `bindings[${index}].capabilityKey`, 128);
    if (!capabilityKeys.has(capabilityKey)) {
      throw new LogicalValidationError(`Binding ${id} references unknown capability: ${capabilityKey}`);
    }
    if (typeof raw.direction !== 'string' || !(BINDING_DIRECTIONS as readonly string[]).includes(raw.direction)) {
      throw new LogicalValidationError(`bindings[${index}].direction must be read, write or both`);
    }
    const direction = raw.direction as TLogicalBindingDirection;
    if (typeof raw.provider !== 'string' || !(BINDING_PROVIDERS as readonly string[]).includes(raw.provider)) {
      throw new LogicalValidationError(`bindings[${index}].provider must be vuesp or adapter`);
    }
    const provider = raw.provider as TLogicalBindingProvider;
    const deviceId = requireString(raw.deviceId, `bindings[${index}].deviceId`, 256);
    const entityKey = requireString(raw.entityKey, `bindings[${index}].entityKey`, 256);
    if (raw.transform !== undefined) {
      if (!isRecord(raw.transform) || raw.transform.kind !== 'none') {
        throw new LogicalValidationError(`bindings[${index}].transform is not supported`);
      }
    }
    if (options.hasEntity && !options.hasEntity(deviceId, entityKey)) {
      throw new LogicalValidationError(`Raw entity is not available: ${deviceId}/${entityKey}`);
    }
    return {
      id,
      capabilityKey,
      direction,
      provider,
      deviceId,
      entityKey,
      transform: { kind: 'none' },
    };
  });
};

const parseExpose = (value: unknown, fallback: ILogicalExpose): ILogicalExpose => {
  if (value === undefined || value === null) return { ...fallback };
  if (!isRecord(value)) throw new LogicalValidationError('expose must be an object');
  if (has(value, 'ha') && typeof value.ha !== 'boolean') {
    throw new LogicalValidationError('expose.ha must be a boolean');
  }
  if (has(value, 'yandex') && value.yandex !== undefined && typeof value.yandex !== 'boolean') {
    throw new LogicalValidationError('expose.yandex must be a boolean');
  }
  const ha = typeof value.ha === 'boolean' ? value.ha : fallback.ha;
  const yandex = typeof value.yandex === 'boolean' ? value.yandex : undefined;
  return { ha, ...(yandex === undefined ? {} : { yandex }) };
};

const parseAliases = (value: unknown): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new LogicalValidationError('aliases must be an array of strings');
  const aliases: string[] = [];
  for (const [index, alias] of value.entries()) {
    if (typeof alias !== 'string') throw new LogicalValidationError(`aliases[${index}] must be a string`);
    const trimmed = alias.trim();
    if (trimmed) aliases.push(trimmed);
  }
  return aliases;
};

export const parseLogicalDeviceInput = (
  value: unknown,
  options: ILogicalParseOptions = {},
): ILogicalDevice => {
  if (!isRecord(value)) throw new LogicalValidationError('Logical device must be an object');
  const logicalId = requireString(value.logicalId, 'logicalId', 128);
  const name = requireString(value.name, 'name', 128);
  const area = optionalString(value.area, 'area', 128);
  const aliases = parseAliases(value.aliases);
  const icon = optionalString(value.icon, 'icon', 128);
  const parentDeviceId = optionalString(value.parentDeviceId, 'parentDeviceId', 256);
  const capabilities = parseCapabilities(value.capabilities);
  const bindings = parseBindings(value.bindings, new Set(capabilities.map(item => item.key)), options);
  const expose = parseExpose(value.expose, { ha: true });
  if (value.source !== undefined && value.source !== null) {
    if (typeof value.source !== 'string' || !(DEVICE_SOURCES as readonly string[]).includes(value.source)) {
      throw new LogicalValidationError('source must be vuesp or manual');
    }
  }
  const source = typeof value.source === 'string' ? value.source as TLogicalDeviceSource : 'manual';
  return {
    logicalId,
    name,
    ...(area === undefined ? {} : { area }),
    aliases,
    ...(icon === undefined ? {} : { icon }),
    ...(parentDeviceId === undefined ? {} : { parentDeviceId }),
    capabilities,
    bindings,
    expose,
    source,
  };
};

export const normalizeOnOff = (value: unknown): boolean | undefined => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return undefined;
    if (value === 1) return true;
    if (value === 0) return false;
    return undefined;
  }
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (['1', 'true', 'on', 'вкл'].includes(text)) return true;
    if (['0', 'false', 'off', 'выкл'].includes(text)) return false;
  }
  return undefined;
};

export const normalizeLogicalValue = (
  capability: ILogicalCapability,
  value: unknown,
): TLogicalValueNormalization => {
  if (capability.type === 'sensor' || capability.access === 'r') {
    return { ok: false, code: 'read_only', message: `Capability ${capability.key} is read-only` };
  }
  if (capability.type === 'on_off') {
    const normalized = normalizeOnOff(value);
    if (normalized === undefined) {
      return { ok: false, code: 'invalid_value', message: `${capability.name} expects a boolean value` };
    }
    return { ok: true, value: normalized };
  }
  if (capability.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, code: 'invalid_value', message: `${capability.name} expects a number` };
    }
    if (capability.min !== undefined && value < capability.min) {
      return { ok: false, code: 'invalid_value', message: `${capability.name} must be at least ${capability.min}` };
    }
    if (capability.max !== undefined && value > capability.max) {
      return { ok: false, code: 'invalid_value', message: `${capability.name} must be at most ${capability.max}` };
    }
    return { ok: true, value };
  }
  if (capability.type === 'enum') {
    const items = capability.items ?? [];
    if (typeof value !== 'string' || !items.some(item => item.value === value)) {
      return { ok: false, code: 'invalid_value', message: `${capability.name} has an unknown value` };
    }
    return { ok: true, value };
  }
  if (capability.type === 'text' || capability.type === 'color') {
    if (typeof value !== 'string') {
      return { ok: false, code: 'invalid_value', message: `${capability.name} expects a string` };
    }
    return { ok: true, value };
  }
  return { ok: false, code: 'invalid_value', message: `Unsupported capability type: ${capability.type}` };
};
