/** WebSocket endpoint used by the Android informer app. */
export const PHONE_WS_PATH = '/ws/phone';

export const PHONE_PROTOCOL_VERSION = 1;

/** Highest valid device id: unsigned 32-bit range excludes 0 and 0xffffffff. */
export const PHONE_DEVICE_ID_MAX = 0xfffffffe;

/** Parses a raw unsigned 32-bit phone device id (1..0xfffffffe) into a decimal string. */
export const parsePhoneDeviceId = (value: unknown): string | null => {
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' && /^\d+$/.test(value.trim())
      ? Number(value.trim())
      : Number.NaN;
  if (!Number.isSafeInteger(numeric) || numeric < 1 || numeric > PHONE_DEVICE_ID_MAX) return null;
  return String(numeric);
};

export interface IPhoneBatteryTelemetry {
  level?: number;
  charging?: boolean;
  temperatureC?: number;
}

export interface IPhoneScreenTelemetry {
  on?: boolean;
  brightness?: number;
}

export interface IPhoneNetworkTelemetry {
  wifiRssiDbm?: number;
  wifiSsid?: string;
  ip?: string;
}

export interface IPhoneMemoryTelemetry {
  usedMb?: number;
  totalMb?: number;
}

export interface IPhoneStorageTelemetry {
  usedMb?: number;
  totalMb?: number;
}

export interface IPhoneSystemTelemetry {
  battery?: IPhoneBatteryTelemetry;
  screen?: IPhoneScreenTelemetry;
  network?: IPhoneNetworkTelemetry;
  uptimeMs?: number;
  memory?: IPhoneMemoryTelemetry;
  storage?: IPhoneStorageTelemetry;
  lastTts?: string;
  lastMessage?: string;
}

export interface IPhoneAccelerometerTelemetry {
  x?: number;
  y?: number;
  z?: number;
}

export interface IPhoneSensorsTelemetry {
  light?: number;
  proximity?: number;
  accelerometer?: IPhoneAccelerometerTelemetry;
}

export interface IPhoneHelloMessage {
  type: 'hello';
  v?: number;
  deviceId: string | number;
  name?: string;
  model?: string;
  android?: string;
  app?: string;
}

export interface IPhoneTelemetryMessage {
  type: 'telemetry';
  at?: number;
  system?: IPhoneSystemTelemetry;
  sensors?: IPhoneSensorsTelemetry;
}

export interface IPhoneCommandResultMessage {
  type: 'command_result';
  requestId: string;
  ok: boolean;
  error?: string;
}

export interface IPhonePingMessage {
  type: 'ping';
}

export type TPhoneClientMessage =
  | IPhoneHelloMessage
  | IPhoneTelemetryMessage
  | IPhoneCommandResultMessage
  | IPhonePingMessage;

export interface IPhoneHelloAckMessage {
  type: 'hello_ack';
  deviceId: string;
  name: string;
}

export interface IPhoneCommandMessage {
  type: 'command';
  requestId: string;
  entityKey: string;
  value: unknown;
}

export interface IPhoneErrorResponse {
  type: 'error';
  error: string;
}

export interface IPhonePongMessage {
  type: 'pong';
}

export type TPhoneServerMessage =
  | IPhoneHelloAckMessage
  | IPhoneCommandMessage
  | IPhoneErrorResponse
  | IPhonePongMessage;

export const isPhoneSocketPath = (pathname: string): boolean =>
  pathname === PHONE_WS_PATH || pathname === `${PHONE_WS_PATH}/`;
