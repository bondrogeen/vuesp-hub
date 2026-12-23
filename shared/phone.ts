/** WebSocket endpoint used by the Android informer app. */
export const PHONE_WS_PATH = '/ws/phone';

/** UDP port used by the Android informer announce broadcast. */
export const PHONE_ANNOUNCE_PORT = 12345;

/** First byte of the Android informer UDP announce packet. */
export const PHONE_ANNOUNCE_TYPE = 0x02;

/** Hub device id prefix for phones. */
export const PHONE_DEVICE_PREFIX = 'phone:';

export const PHONE_PROTOCOL_VERSION = 1;

export interface IPhoneAnnouncePayload {
  v?: number;
  deviceId: string;
  name?: string;
  model?: string;
}

export interface IDiscoveredPhone {
  kind: 'phone';
  deviceId: string;
  rawId: string;
  name: string;
  ip: string;
  source: 'announce';
}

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
  deviceId: string;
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

/** Adds the hub prefix once, even if the raw id already contains it. */
export const phoneDeviceId = (rawId: string): string => {
  const id = rawId.trim();
  return id.startsWith(PHONE_DEVICE_PREFIX) ? id : `${PHONE_DEVICE_PREFIX}${id}`;
};

/** Strips the hub prefix from a phone id. */
export const phoneRawId = (deviceId: string): string => {
  const id = deviceId.trim();
  return id.startsWith(PHONE_DEVICE_PREFIX) ? id.slice(PHONE_DEVICE_PREFIX.length) : id;
};

export const isPhoneSocketPath = (pathname: string): boolean =>
  pathname === PHONE_WS_PATH || pathname === `${PHONE_WS_PATH}/`;
