import { parsePhoneDeviceId } from './phone.ts';

export type TDeviceProtocol = 'vuesp' | 'phone';
export type TDeviceKind = 'esp' | 'android' | 'phone';

/** UDP port used by Vuesp devices to announce themselves on the LAN. */
export const DEVICE_DISCOVERY_PORT = 12345;

export const deviceKindDefaultPort = (kind: TDeviceKind): number => (kind === 'esp' ? 80 : 8080);

export interface IDeviceRecord {
  id: number;
  uuid: string;
  protocol: TDeviceProtocol;
  kind: TDeviceKind;
  port: number;
  deviceId: number | string;
  name: string;
  ip: string;
  firmware: number[];
  addedAt: string;
}

export interface IDeviceConnectionRecord extends IDeviceRecord {
  username: string;
  password: string;
}

export interface IDiscoveredDevice {
  command: 98;
  firmware: [number, number, number];
  deviceId: number;
  name: string;
  ip: string;
  source: 'announce';
  kind: TDeviceKind;
  port: number;
}

export interface IDeviceCreateInput {
  protocol?: TDeviceProtocol;
  kind?: TDeviceKind;
  port?: number;
  deviceId: number | string;
  name: string;
  /** Required for phone devices. Vuesp devices resolve their address via UDP discovery. */
  ip?: string;
  firmware?: number[];
  username?: string;
  password?: string;
}

export interface IDeviceUpdateInput {
  name?: string;
  ip?: string;
  kind?: TDeviceKind;
  port?: number;
  username?: string;
  password?: string;
}

export type TDeviceCommandPayload = Record<string, unknown>;

export interface IDeviceCommand {
  comm: string;
  data?: TDeviceCommandPayload;
}

export type TTargetedDeviceCommand = IDeviceCommand & ({ ip: string; name?: string } | { ip?: string; name: string });

export interface IDeviceEventPayload {
  event: string;
  id: string | number;
  uuid?: string;
  legacyId?: number;
  key?: string;
  data?: unknown;
  ip?: string;
  name?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export const isRecordValue = isRecord;

const isByte = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 255;

const isDeviceId = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff;

const isDeviceKind = (value: unknown): value is TDeviceKind =>
  value === 'esp' || value === 'android' || value === 'phone';

const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535;

const parseDeviceKind = (value: unknown, fallback: TDeviceKind): TDeviceKind => {
  if (value === undefined) return fallback;
  if (!isDeviceKind(value)) throw new TypeError('Device kind must be esp, android or phone');
  return value;
};

const parsePort = (value: unknown, fallback: number): number => {
  if (value === undefined) return fallback;
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : Number.NaN;
  if (!isPort(numeric)) throw new TypeError('Port must be an integer between 1 and 65535');
  return numeric;
};

const isValidFirmware = (value: unknown): value is number[] => Array.isArray(value) && value.length <= 3 && value.every(isByte);

const optionalString = (input: Record<string, unknown>, key: string, maxLength: number): string | undefined => {
  const value = input[key];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > maxLength) {
    throw new TypeError(`${key} must be a string of at most ${maxLength} characters`);
  }
  return value;
};

const optionalCredential = (input: Record<string, unknown>, key: string, maxLength: number): string | undefined => {
  if (input[key] === null) return '';
  return optionalString(input, key, maxLength);
};

const commandFields = (value: unknown): IDeviceCommand => {
  if (!isRecord(value)) throw new TypeError('Command data must be an object');
  const comm = value.comm;
  if (typeof comm !== 'string' || !/^[A-Za-z0-9_.:-]{1,64}$/.test(comm)) {
    throw new TypeError('A valid command name is required');
  }
  const data = value.data;
  if (data !== undefined && !isRecord(data)) {
    throw new TypeError('Command payload must be an object');
  }
  return { comm, ...(isRecord(data) ? { data } : {}) };
};

export const parseDeviceCreateInput = (value: unknown): IDeviceCreateInput => {
  if (!isRecord(value)) throw new TypeError('Device data must be an object');

  const protocol = value.protocol === undefined ? 'vuesp' : value.protocol;
  if (protocol !== 'vuesp' && protocol !== 'phone') {
    throw new TypeError('Device protocol must be vuesp or phone');
  }

  const defaultKind: TDeviceKind = protocol === 'phone' ? 'phone' : 'esp';
  const kind = parseDeviceKind(value.kind, defaultKind);
  if (protocol === 'phone' && kind !== 'phone') {
    throw new TypeError('Phone device kind must be phone');
  }
  if (protocol === 'vuesp' && kind === 'phone') {
    throw new TypeError('Device kind must be esp or android');
  }
  const port = parsePort(value.port, deviceKindDefaultPort(kind));

  let deviceId: number | string;
  let firmwareVersion: number[] = [];
  let username: string | undefined;
  let password: string | undefined;

  if (protocol === 'phone') {
    const parsedPhoneId = parsePhoneDeviceId(value.deviceId);
    if (!parsedPhoneId) {
      throw new TypeError('Phone device ID must be an unsigned 32-bit integer');
    }
    deviceId = parsedPhoneId;
  } else {
    const { firmware } = value;
    const parsedDeviceId = typeof value.deviceId === 'string' && /^\d+$/.test(value.deviceId) ? Number(value.deviceId) : value.deviceId;
    if (!isDeviceId(parsedDeviceId)) {
      throw new TypeError('Device ID must be an unsigned 32-bit integer');
    }
    deviceId = parsedDeviceId;
    if (firmware !== undefined) {
      if (!isValidFirmware(firmware)) {
        throw new TypeError('Firmware version must contain up to three byte values');
      }
      firmwareVersion = [...firmware];
    }
    username = optionalCredential(value, 'username', 128);
    password = optionalCredential(value, 'password', 256);
  }

  const name = optionalString(value, 'name', 64)?.trim() ?? '';
  const ip = optionalString(value, 'ip', 45)?.trim() ?? '';
  if (!name) throw new TypeError('Name must contain 1 to 64 characters');
  // Vuesp devices are identified by kind + deviceId and may have no cached
  // address yet: the hub learns it from UDP announces. Phone devices still
  // require an explicit address.
  if (protocol === 'phone' && !ip) throw new TypeError('A valid IPv4 or IPv6 address is required');

  return {
    protocol,
    kind,
    port,
    deviceId,
    firmware: firmwareVersion,
    name,
    ip,
    ...(username === undefined ? {} : { username }),
    ...(password === undefined ? {} : { password }),
  };
};

export const parseDeviceUpdateInput = (value: unknown): IDeviceUpdateInput => {
  if (!isRecord(value)) throw new TypeError('Device data must be an object');
  const kind = value.kind === undefined ? undefined : parseDeviceKind(value.kind, 'esp');
  if (kind === 'phone') {
    throw new TypeError('Device kind must be esp or android');
  }
  const port = value.port === undefined ? undefined : parsePort(value.port, 80);
  return {
    ...(value.name === undefined ? {} : { name: optionalString(value, 'name', 64) }),
    ...(value.ip === undefined ? {} : { ip: optionalString(value, 'ip', 45) }),
    ...(kind === undefined ? {} : { kind }),
    ...(port === undefined ? {} : { port }),
    ...(value.username === undefined ? {} : { username: optionalCredential(value, 'username', 128) }),
    ...(value.password === undefined ? {} : { password: optionalCredential(value, 'password', 256) }),
  };
};

export const parseTargetedDeviceCommand = (value: unknown): TTargetedDeviceCommand => {
  if (!isRecord(value)) throw new TypeError('Command request must be an object');
  const command = commandFields(value);
  const ip = optionalString(value, 'ip', 45)?.trim();
  const name = optionalString(value, 'name', 64)?.trim();
  if (!ip && !name) throw new TypeError('A device and command are required');
  if (ip) return { ...command, ip, ...(name ? { name } : {}) };
  if (!name) throw new TypeError('A device and command are required');
  return { ...command, name };
};

export const parseBroadcastDeviceCommand = (value: unknown): IDeviceCommand => commandFields(value);

export const isDeviceEventPayload = (value: unknown): value is IDeviceEventPayload => {
  if (!isRecord(value)) return false;
  return (
    typeof value.event === 'string' &&
    value.event.length > 0 &&
    value.event.length <= 64 &&
    ((typeof value.id === 'string' && value.id.length > 0 && value.id.length <= 128) || (typeof value.id === 'number' && Number.isSafeInteger(value.id))) &&
    (value.key === undefined || (typeof value.key === 'string' && value.key.length <= 128 && !['__proto__', 'prototype', 'constructor'].includes(value.key))) &&
    !(typeof value.id === 'string' && ['__proto__', 'prototype', 'constructor'].includes(value.id))
  );
};

export const isDiscoveredDevice = (value: unknown): value is IDiscoveredDevice => {
  if (!isRecord(value)) return false;
  return (
    value.command === 98 &&
    isValidFirmware(value.firmware) &&
    value.firmware.length === 3 &&
    isDeviceId(value.deviceId) &&
    typeof value.name === 'string' &&
    value.name.length > 0 &&
    value.name.length <= 45 &&
    typeof value.ip === 'string' &&
    (value.kind === 'esp' || value.kind === 'android') &&
    isPort(value.port)
  );
};
