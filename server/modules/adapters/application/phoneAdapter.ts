import { randomUUID } from 'node:crypto';

import type {
  IAdapterEntityValue,
  IAdapterEvent,
  IAdapterHealth,
  IAdapterResult,
  IDeviceAdapter,
  IDeviceDescriptor,
} from '@core/application/deviceAdapter.ts';
import { isRecordValue } from '@root/shared/device.ts';
import { errorMessage } from '@root/shared/errors.ts';
import {
  phoneDeviceId,
  phoneRawId,
  type IPhoneAccelerometerTelemetry,
  type IPhoneBatteryTelemetry,
  type IPhoneCommandMessage,
  type IPhoneCommandResultMessage,
  type IPhoneErrorResponse,
  type IPhoneHelloAckMessage,
  type IPhoneHelloMessage,
  type IPhoneMemoryTelemetry,
  type IPhoneNetworkTelemetry,
  type IPhonePongMessage,
  type IPhoneScreenTelemetry,
  type IPhoneSensorsTelemetry,
  type IPhoneStorageTelemetry,
  type IPhoneSystemTelemetry,
  type IPhoneTelemetryMessage,
} from '@root/shared/phone.ts';

const DEFAULT_COMMAND_TIMEOUT_MS = 4_000;

const BATTERY_DISPLAY_UNIT = '%';
const TEMPERATURE_UNIT = '°C';

export interface IPhoneTransport {
  sendText(text: string): void | Promise<void>;
  onMessage(handler: (text: string) => void): (() => void) | void;
  onClose(handler: () => void): (() => void) | void;
  close(): void | Promise<void>;
}

export interface IPhoneTransportMeta {
  remoteAddress?: string;
  ip?: string;
}

export interface IPhoneAdapterOptions {
  id?: string;
  commandTimeoutMs?: number;
}

interface IPhoneSession {
  transport: IPhoneTransport;
  meta: IPhoneTransportMeta;
  deviceId?: string;
  offMessage?: () => void;
  offClose?: () => void;
}

interface IPhoneDevice {
  deviceId: string;
  rawId: string;
  name: string;
  ip?: string;
  online: boolean;
  lastSeen: number;
  at?: number;
  system: IPhoneSystemTelemetry;
  sensors: IPhoneSensorsTelemetry;
  transport?: IPhoneTransport;
}

interface IPendingCommand {
  resolve: (result: IAdapterResult) => void;
  timer: ReturnType<typeof setTimeout>;
  deviceId: string;
  entityKey: string;
  value: unknown;
  transport: IPhoneTransport;
}

const numberValue = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const booleanValue = (value: unknown): boolean | undefined =>
  typeof value === 'boolean' ? value : undefined;

const stringValue = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

const cleanBattery = (value: unknown): IPhoneBatteryTelemetry => {
  if (!isRecordValue(value)) return {};
  return {
    ...(numberValue(value.level) === undefined ? {} : { level: numberValue(value.level) }),
    ...(booleanValue(value.charging) === undefined ? {} : { charging: booleanValue(value.charging) }),
    ...(numberValue(value.temperatureC) === undefined ? {} : { temperatureC: numberValue(value.temperatureC) }),
  };
};

const cleanScreen = (value: unknown): IPhoneScreenTelemetry => {
  if (!isRecordValue(value)) return {};
  return {
    ...(booleanValue(value.on) === undefined ? {} : { on: booleanValue(value.on) }),
    ...(numberValue(value.brightness) === undefined ? {} : { brightness: numberValue(value.brightness) }),
  };
};

const cleanNetwork = (value: unknown): IPhoneNetworkTelemetry => {
  if (!isRecordValue(value)) return {};
  return {
    ...(numberValue(value.wifiRssiDbm) === undefined ? {} : { wifiRssiDbm: numberValue(value.wifiRssiDbm) }),
    ...(stringValue(value.wifiSsid) === undefined ? {} : { wifiSsid: stringValue(value.wifiSsid) }),
    ...(stringValue(value.ip) === undefined ? {} : { ip: stringValue(value.ip) }),
  };
};

const cleanMemory = (value: unknown): IPhoneMemoryTelemetry => {
  if (!isRecordValue(value)) return {};
  return {
    ...(numberValue(value.usedMb) === undefined ? {} : { usedMb: numberValue(value.usedMb) }),
    ...(numberValue(value.totalMb) === undefined ? {} : { totalMb: numberValue(value.totalMb) }),
  };
};

const cleanStorage = (value: unknown): IPhoneStorageTelemetry => {
  if (!isRecordValue(value)) return {};
  return {
    ...(numberValue(value.usedMb) === undefined ? {} : { usedMb: numberValue(value.usedMb) }),
    ...(numberValue(value.totalMb) === undefined ? {} : { totalMb: numberValue(value.totalMb) }),
  };
};

const cleanAccelerometer = (value: unknown): IPhoneAccelerometerTelemetry => {
  if (!isRecordValue(value)) return {};
  return {
    ...(numberValue(value.x) === undefined ? {} : { x: numberValue(value.x) }),
    ...(numberValue(value.y) === undefined ? {} : { y: numberValue(value.y) }),
    ...(numberValue(value.z) === undefined ? {} : { z: numberValue(value.z) }),
  };
};

const hasKeys = (value: object): boolean => Object.keys(value).length > 0;

export class PhoneAdapter implements IDeviceAdapter {
  readonly id: string;
  readonly protocol = 'phone';
  readonly mode = 'push' as const;
  private readonly commandTimeoutMs: number;
  private readonly devices = new Map<string, IPhoneDevice>();
  private readonly sessions = new Map<IPhoneTransport, IPhoneSession>();
  private readonly pending = new Map<string, IPendingCommand>();
  private readonly listeners = new Set<(event: IAdapterEvent) => void>();
  private started = false;

  constructor({ id = 'phone', commandTimeoutMs = DEFAULT_COMMAND_TIMEOUT_MS }: IPhoneAdapterOptions = {}) {
    this.id = id;
    this.commandTimeoutMs = commandTimeoutMs;
  }

  async start(): Promise<void> {
    this.started = true;
  }

  async stop(): Promise<void> {
    this.started = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, error: 'Adapter stopped' });
    }
    this.pending.clear();
    for (const session of [...this.sessions.values()]) {
      session.offMessage?.();
      session.offClose?.();
      this.sessions.delete(session.transport);
      try {
        await session.transport.close();
      } catch {
        // Closing an already closed transport is fine.
      }
    }
    for (const device of this.devices.values()) {
      device.online = false;
      device.transport = undefined;
    }
  }

  async health(): Promise<IAdapterHealth> {
    return { status: this.started ? 'ready' : 'stopped', updatedAt: Date.now() };
  }

  async listDevices(): Promise<IDeviceDescriptor[]> {
    return [...this.devices.values()].map(device => ({
      deviceId: device.deviceId,
      name: device.name,
      protocol: this.protocol,
      ...(device.ip ? { ip: device.ip } : {}),
      online: device.online,
      entities: this.entities(device),
    }));
  }

  async execute(command: { requestId: string; deviceId: string; entityKey: string; value: unknown }): Promise<IAdapterResult> {
    const device = this.devices.get(command.deviceId);
    if (!device) return { ok: false, error: `Device not found: ${command.deviceId}` };
    if (!device.online || !device.transport) return { ok: false, error: 'Device is offline' };
    const transport = device.transport;

    let value: unknown;
    switch (command.entityKey) {
      case 'screen_brightness': {
        if (typeof command.value !== 'number' || !Number.isFinite(command.value)) {
          return { ok: false, error: 'screen_brightness must be a number' };
        }
        value = Math.min(100, Math.max(0, Math.round(command.value)));
        break;
      }
      case 'tts': {
        if (typeof command.value !== 'string' || !command.value.trim()) {
          return { ok: false, error: 'tts must be a non-empty string' };
        }
        value = command.value;
        break;
      }
      case 'message': {
        if (typeof command.value !== 'string') {
          return { ok: false, error: 'message must be a string' };
        }
        value = command.value;
        break;
      }
      default:
        return { ok: false, error: `Entity is not writable: ${command.entityKey}` };
    }

    const requestId = command.requestId || randomUUID();
    if (this.pending.has(requestId)) return { ok: false, error: 'Duplicate requestId' };
    const message: IPhoneCommandMessage = {
      type: 'command',
      requestId,
      entityKey: command.entityKey,
      value,
    };

    return await new Promise<IAdapterResult>(resolve => {
      const timer = setTimeout(() => {
        const pending = this.pending.get(requestId);
        if (!pending) return;
        this.pending.delete(requestId);
        pending.resolve({ ok: false, error: `Command timed out after ${this.commandTimeoutMs}ms` });
      }, this.commandTimeoutMs);
      timer.unref?.();

      this.pending.set(requestId, {
        resolve,
        timer,
        deviceId: device.deviceId,
        entityKey: command.entityKey,
        value,
        transport,
      });

      try {
        const result = transport.sendText(JSON.stringify(message));
        if (result && typeof (result as Promise<void>).then === 'function') {
          void Promise.resolve(result).catch(error => {
            const pending = this.pending.get(requestId);
            if (!pending) return;
            this.pending.delete(requestId);
            clearTimeout(pending.timer);
            pending.resolve({ ok: false, error: errorMessage(error) });
          });
        }
      } catch (error) {
        const pending = this.pending.get(requestId);
        if (pending) {
          this.pending.delete(requestId);
          clearTimeout(pending.timer);
        }
        resolve({ ok: false, error: errorMessage(error) });
      }
    });
  }

  onEvent(handler: (event: IAdapterEvent) => void): () => void {
    this.listeners.add(handler);
    return () => this.listeners.delete(handler);
  }

  attachTransport(transport: IPhoneTransport, meta: IPhoneTransportMeta = {}): () => void {
    const existing = this.sessions.get(transport);
    if (existing) this.detachSession(existing);

    const session: IPhoneSession = { transport, meta };
    const offMessage = transport.onMessage(text => this.handleMessage(session, text));
    const offClose = transport.onClose(() => this.handleClose(session));
    if (typeof offMessage === 'function') session.offMessage = offMessage;
    if (typeof offClose === 'function') session.offClose = offClose;
    this.sessions.set(transport, session);

    return () => {
      if (this.sessions.get(transport) === session) this.detachSession(session);
    };
  }

  private detachSession(session: IPhoneSession): void {
    session.offMessage?.();
    session.offClose?.();
    session.offMessage = undefined;
    session.offClose = undefined;
    if (this.sessions.get(session.transport) === session) this.sessions.delete(session.transport);
  }

  private handleMessage(session: IPhoneSession, text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.sendError(session.transport, 'Invalid JSON');
      return;
    }
    if (!isRecordValue(parsed) || typeof parsed.type !== 'string') {
      this.sendError(session.transport, 'Message must be an object with a type');
      return;
    }

    switch (parsed.type) {
      case 'hello':
        this.handleHello(session, parsed as unknown as IPhoneHelloMessage);
        break;
      case 'telemetry':
        this.handleTelemetry(session, parsed as unknown as IPhoneTelemetryMessage);
        break;
      case 'command_result':
        this.handleCommandResult(session.transport, parsed as unknown as IPhoneCommandResultMessage);
        break;
      case 'ping': {
        const pong: IPhonePongMessage = { type: 'pong' };
        this.send(session.transport, pong);
        break;
      }
      default:
        this.sendError(session.transport, `Unsupported message type: ${parsed.type}`);
    }
  }

  private handleHello(session: IPhoneSession, message: IPhoneHelloMessage): void {
    const rawId = typeof message.deviceId === 'string' ? phoneRawId(message.deviceId) : '';
    if (!rawId) {
      this.sendError(session.transport, 'deviceId is required');
      return;
    }
    const deviceId = phoneDeviceId(rawId);
    const name = stringValue(message.name)?.trim() || stringValue(message.model)?.trim();
    const remoteAddress = session.meta.remoteAddress ?? session.meta.ip;

    if (session.deviceId && session.deviceId !== deviceId) {
      const previousDevice = this.devices.get(session.deviceId);
      if (previousDevice && previousDevice.transport === session.transport) {
        previousDevice.online = false;
        previousDevice.transport = undefined;
        this.emit({ type: 'device', deviceId: previousDevice.deviceId, at: Date.now() });
      }
    }

    let device = this.devices.get(deviceId);
    if (!device) {
      device = {
        deviceId,
        rawId,
        name: name || `Android ${rawId}`,
        ...(remoteAddress ? { ip: remoteAddress } : {}),
        online: true,
        lastSeen: Date.now(),
        system: {},
        sensors: {},
      };
      this.devices.set(deviceId, device);
    } else {
      if (name) device.name = name;
      else if (!device.name) device.name = `Android ${rawId}`;
      if (!device.ip && remoteAddress) device.ip = remoteAddress;
    }
    const previousTransport = device.transport;
    if (previousTransport && previousTransport !== session.transport) {
      const previousSession = this.sessions.get(previousTransport);
      if (previousSession) this.detachSession(previousSession);
      try {
        void Promise.resolve(previousTransport.close()).catch(() => undefined);
      } catch {
        // Closing an already closed transport is fine.
      }
    }
    device.online = true;
    device.lastSeen = Date.now();
    device.transport = session.transport;
    session.deviceId = deviceId;

    const ack: IPhoneHelloAckMessage = { type: 'hello_ack', deviceId, name: device.name };
    this.send(session.transport, ack);
    this.emit({ type: 'device', deviceId, at: Date.now() });
  }

  private handleTelemetry(session: IPhoneSession, message: IPhoneTelemetryMessage): void {
    const device = session.deviceId ? this.devices.get(session.deviceId) : undefined;
    if (!device) {
      this.sendError(session.transport, 'hello is required before telemetry');
      return;
    }

    if (isRecordValue(message.system)) device.system = this.mergeSystem(device.system, message.system);
    if (isRecordValue(message.sensors)) device.sensors = this.mergeSensors(device.sensors, message.sensors);
    if (numberValue(message.at) !== undefined) device.at = numberValue(message.at);

    const ip = device.system.network?.ip?.trim();
    if (ip) device.ip = ip;
    device.lastSeen = Date.now();
    this.emit({ type: 'device', deviceId: device.deviceId, at: Date.now() });
  }

  private mergeSystem(current: IPhoneSystemTelemetry, incoming: IPhoneSystemTelemetry): IPhoneSystemTelemetry {
    const next: IPhoneSystemTelemetry = { ...current };
    if (isRecordValue(incoming.battery)) {
      const battery = cleanBattery(incoming.battery);
      next.battery = { ...current.battery, ...battery };
    }
    if (isRecordValue(incoming.screen)) {
      const screen = cleanScreen(incoming.screen);
      next.screen = { ...current.screen, ...screen };
    }
    if (isRecordValue(incoming.network)) {
      const network = cleanNetwork(incoming.network);
      next.network = { ...current.network, ...network };
    }
    if (isRecordValue(incoming.memory)) {
      const memory = cleanMemory(incoming.memory);
      next.memory = { ...current.memory, ...memory };
    }
    if (isRecordValue(incoming.storage)) {
      const storage = cleanStorage(incoming.storage);
      next.storage = { ...current.storage, ...storage };
    }
    const uptimeMs = numberValue(incoming.uptimeMs);
    if (uptimeMs !== undefined) next.uptimeMs = uptimeMs;
    const lastTts = stringValue(incoming.lastTts);
    if (lastTts !== undefined) next.lastTts = lastTts;
    const lastMessage = stringValue(incoming.lastMessage);
    if (lastMessage !== undefined) next.lastMessage = lastMessage;
    return next;
  }

  private mergeSensors(current: IPhoneSensorsTelemetry, incoming: IPhoneSensorsTelemetry): IPhoneSensorsTelemetry {
    const next: IPhoneSensorsTelemetry = { ...current };
    const light = numberValue(incoming.light);
    if (light !== undefined) next.light = light;
    const proximity = numberValue(incoming.proximity);
    if (proximity !== undefined) next.proximity = proximity;
    if (isRecordValue(incoming.accelerometer)) {
      const accelerometer = cleanAccelerometer(incoming.accelerometer);
      if (hasKeys(accelerometer)) next.accelerometer = { ...current.accelerometer, ...accelerometer };
    }
    return next;
  }

  private handleCommandResult(transport: IPhoneTransport, message: IPhoneCommandResultMessage): void {
    const requestId = typeof message.requestId === 'string' ? message.requestId : '';
    if (!requestId) return;
    const pending = this.pending.get(requestId);
    if (!pending || pending.transport !== transport) return;
    this.pending.delete(requestId);
    clearTimeout(pending.timer);

    const ok = message.ok === true;
    if (ok && this.applyCommandState(pending.deviceId, pending.entityKey, pending.value)) {
      this.emit({ type: 'device', deviceId: pending.deviceId, at: Date.now() });
    }
    const error = stringValue(message.error)?.trim();
    pending.resolve(ok ? { ok: true } : { ok: false, error: error || 'Command failed' });
  }

  private applyCommandState(deviceId: string, entityKey: string, value: unknown): boolean {
    const device = this.devices.get(deviceId);
    if (!device) return false;
    switch (entityKey) {
      case 'screen_brightness': {
        const brightness = numberValue(value);
        if (brightness === undefined) return false;
        device.system = { ...device.system, screen: { ...device.system.screen, brightness } };
        return true;
      }
      case 'tts': {
        if (typeof value !== 'string') return false;
        device.system = { ...device.system, lastTts: value };
        return true;
      }
      case 'message': {
        if (typeof value !== 'string') return false;
        device.system = { ...device.system, lastMessage: value };
        return true;
      }
      default:
        return false;
    }
  }

  private handleClose(session: IPhoneSession): void {
    const { transport } = session;
    for (const [requestId, pending] of this.pending) {
      if (pending.transport !== transport) continue;
      clearTimeout(pending.timer);
      this.pending.delete(requestId);
      pending.resolve({ ok: false, error: 'Device disconnected' });
    }
    this.detachSession(session);

    const device = session.deviceId ? this.devices.get(session.deviceId) : undefined;
    if (device && device.transport === transport) {
      device.online = false;
      device.transport = undefined;
      this.emit({ type: 'device', deviceId: device.deviceId, at: Date.now() });
    }
  }

  private entities(device: IPhoneDevice): IAdapterEntityValue[] {
    const { system, sensors } = device;
    const battery = system.battery;
    const level = numberValue(battery?.level);
    const charging = booleanValue(battery?.charging);
    const temperature = numberValue(battery?.temperatureC);
    const brightness = numberValue(system.screen?.brightness);
    const rssi = numberValue(system.network?.wifiRssiDbm);
    const light = numberValue(sensors.light);
    const lastTts = stringValue(system.lastTts);
    const lastMessage = stringValue(system.lastMessage);

    return [
      {
        key: 'battery_level',
        name: 'Заряд',
        type: 'info',
        entityType: 'sensor',
        writable: false,
        ...(level === undefined ? {} : { value: level, display: `${level} ${BATTERY_DISPLAY_UNIT}` }),
      },
      {
        key: 'battery_charging',
        name: 'Зарядка',
        type: 'info',
        entityType: 'binary_sensor',
        writable: false,
        ...(charging === undefined ? {} : { value: charging, display: charging ? 'Да' : 'Нет' }),
      },
      {
        key: 'battery_temperature',
        name: 'Температура батареи',
        type: 'info',
        entityType: 'sensor',
        writable: false,
        ...(temperature === undefined ? {} : { value: temperature, display: `${temperature.toFixed(1)} ${TEMPERATURE_UNIT}` }),
      },
      {
        key: 'screen_brightness',
        name: 'Яркость экрана',
        type: 'dimmer',
        entityType: 'dimmer',
        writable: true,
        ack: 'state',
        constraints: { min: 0, max: 100, step: 1, unit: '%' },
        ...(brightness === undefined ? {} : { value: brightness, display: `${brightness} %` }),
      },
      {
        key: 'wifi_rssi',
        name: 'Wi-Fi',
        type: 'info',
        entityType: 'sensor',
        writable: false,
        ...(rssi === undefined ? {} : { value: rssi, display: `${rssi} dBm` }),
      },
      {
        key: 'light',
        name: 'Освещённость',
        type: 'info',
        entityType: 'sensor',
        writable: false,
        ...(light === undefined ? {} : { value: light, display: `${light} lx` }),
      },
      {
        key: 'tts',
        name: 'Озвучка',
        type: 'input',
        entityType: 'text',
        writable: true,
        ack: 'none',
        ...(lastTts === undefined ? {} : { value: lastTts }),
        display: lastTts || '—',
      },
      {
        key: 'message',
        name: 'Сообщение',
        type: 'input',
        entityType: 'text',
        writable: true,
        ack: 'none',
        ...(lastMessage === undefined ? {} : { value: lastMessage }),
        display: lastMessage || '—',
      },
    ];
  }

  private send(transport: IPhoneTransport, message: object): void {
    try {
      const result = transport.sendText(JSON.stringify(message));
      if (result && typeof (result as Promise<void>).then === 'function') {
        void Promise.resolve(result).catch(() => undefined);
      }
    } catch {
      // The connection may already be gone; nothing to do.
    }
  }

  private sendError(transport: IPhoneTransport, error: string): void {
    const message: IPhoneErrorResponse = { type: 'error', error };
    this.send(transport, message);
  }

  private emit(event: IAdapterEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // Ignore a bad subscriber.
      }
    }
  }
}
