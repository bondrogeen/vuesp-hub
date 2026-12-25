import type {
  ILogicalDevice,
  ILogicalDeviceGroup,
  ILogicalDeviceView,
  ILogicalRawDevice,
  ILogicalRawEntity,
  ILogicalRawEntityOption,
  ILogicalValueLabels,
  TLogicalBindingProvider,
} from '@/types';

const CYRILLIC_TO_LATIN: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'e',
  ж: 'zh',
  з: 'z',
  и: 'i',
  й: 'y',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ф: 'f',
  х: 'h',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sch',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

const HEX_BYTES = 16;

const randomHexByte = (): string => Math.floor(Math.random() * 256).toString(16).padStart(2, '0');

export const createLogicalUuid = (): string => {
  const cryptoApi = globalThis.crypto;
  const bytes = new Uint8Array(HEX_BYTES);

  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    cryptoApi.getRandomValues(bytes);
  } else {
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Math.floor(Math.random() * 256);
    }
  }

  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  // RFC 4122 version 4 UUID for contexts without crypto.randomUUID.
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  if (!hex) return `${randomHexByte()}${randomHexByte()}-${Date.now().toString(16)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

export const slugifyLogicalName = (value: string): string => {
  const transliterated = value
    .trim()
    .toLowerCase()
    .split('')
    .map(character => CYRILLIC_TO_LATIN[character] ?? character)
    .join('');

  const slug = transliterated
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '');

  return slug || 'device';
};

export const parseLogicalAliases = (value: string): string[] => {
  const seen = new Set<string>();
  const aliases: string[] = [];

  for (const part of value.split(',')) {
    const alias = part.trim();
    if (!alias || seen.has(alias)) continue;
    seen.add(alias);
    aliases.push(alias);
  }

  return aliases;
};

export const formatLogicalAliases = (aliases: string[]): string => aliases.join(', ');

export const toLogicalOn = (value: unknown): boolean => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'on' || normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  return false;
};

export const formatLogicalValue = (value: unknown, labels: ILogicalValueLabels): string => {
  if (value === undefined || value === null || value === '') return labels.empty ?? '—';
  if (typeof value === 'boolean') return value ? labels.on : labels.off;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : (labels.empty ?? '—');
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
};

export const groupLogicalDevices = (devices: ILogicalDeviceView[]): ILogicalDeviceGroup[] => {
  const groups = new Map<string, ILogicalDeviceGroup>();

  for (const device of devices) {
    const parentName = device.parentName?.trim() || device.parentDeviceId?.trim() || '';
    const key = parentName ? `parent:${device.parentDeviceId || device.parentName}` : 'standalone';

    let group = groups.get(key);
    if (!group) {
      group = { key, parentName: parentName || undefined, devices: [] };
      groups.set(key, group);
    }
    group.devices.push(device);
  }

  return [...groups.values()].sort((left, right) => {
    if (!left.parentName && right.parentName) return 1;
    if (left.parentName && !right.parentName) return -1;
    return (left.parentName ?? '').localeCompare(right.parentName ?? '');
  });
};

export const rawEntityRefKey = (deviceId: string, entityKey: string): string => `${deviceId}::${entityKey}`;

export const resolveRawProvider = (device: ILogicalRawDevice): TLogicalBindingProvider => {
  const source = (device.source ?? '').trim().toLowerCase();
  if (!source || source === 'vuesp' || source.includes('vuesp')) return 'vuesp';
  return 'adapter';
};

export const rawEntityOptionName = (device: ILogicalRawDevice, entity: ILogicalRawEntity): string => {
  const base = `${device.name || device.deviceId} → ${entity.key || entity.name}`;
  if (entity.key && entity.name && entity.name !== entity.key) return `${base} · ${entity.name}`;
  return base;
};

export const buildRawEntityOptions = (devices: ILogicalRawDevice[]): ILogicalRawEntityOption[] =>
  devices.flatMap(device =>
    (device.entities ?? []).map(entity => ({
      name: rawEntityOptionName(device, entity),
      value: rawEntityRefKey(device.deviceId, entity.key),
      deviceId: device.deviceId,
      entityKey: entity.key,
      provider: resolveRawProvider(device),
      deviceName: device.name || device.deviceId,
      entity,
    })),
  );

export const toLogicalDevicePayload = (device: ILogicalDeviceView): ILogicalDevice => ({
  logicalId: device.logicalId,
  name: device.name,
  area: device.area,
  aliases: [...device.aliases],
  icon: device.icon,
  parentDeviceId: device.parentDeviceId,
  capabilities: device.capabilities.map(capability => ({
    ...capability,
    items: capability.items?.map(item => ({ ...item })),
  })),
  bindings: device.bindings.map(binding => ({
    ...binding,
    transform: binding.transform ? { ...binding.transform } : undefined,
  })),
  expose: { ...device.expose },
  source: device.source,
});
