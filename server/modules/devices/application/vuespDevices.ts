import { EventEmitter } from 'node:events';
import Device from './vuespDevice.ts';
import type { TProtocolEnums } from '@server/modules/devices/domain/protocols/deviceProtocol.ts';
import type { TDeviceCommandPayload, TDeviceKind, IDeviceConnectionRecord } from '@root/shared/device.ts';

interface DeviceEvent {
  event: string;
  [key: string]: unknown;
}

export interface IDeviceEndpoint {
  ip: string;
  port: number;
}

export interface IVuespDevicesOptions {
  resolveEndpoint?: (kind: TDeviceKind, deviceId: number) => Promise<IDeviceEndpoint | null>;
  onEndpointResolved?: (recordId: number, endpoint: IDeviceEndpoint) => void;
}

class VuespDevices extends EventEmitter {
  #list: IDeviceConnectionRecord[];
  #devices: Device[];
  #isConnected: boolean;
  #options: IVuespDevicesOptions;
  constructor(list: IDeviceConnectionRecord[], options: IVuespDevicesOptions = {}) {
    super();
    this.#list = list;
    this.#devices = [];
    this.#isConnected = false;
    this.#options = options;
    this.init();
  }

  #onEvent(payload: DeviceEvent) {
    const { event } = payload;
    if (event === 'error' && this.listenerCount('error') === 0) {
      this.emit('*', payload);
      const error = (payload as { error?: unknown }).error;
      console.error(error instanceof Error ? error.message : error ?? payload);
      return;
    }
    this.emit(event, payload);
    if (event !== 'raw') this.emit('*', payload);
  }

  async init() {
    try {
      this.#list.forEach((options, index) => {
        const resolveEndpoint = this.#options.resolveEndpoint;
        const onEndpointResolved = this.#options.onEndpointResolved;
        this.#devices[index] = new Device({
          ...options,
          deviceId: typeof options.deviceId === 'number' ? options.deviceId : undefined,
          kind: options.kind,
          port: options.port,
          recordId: options.id,
          ...(resolveEndpoint && typeof options.deviceId === 'number'
            ? { resolveEndpoint: () => resolveEndpoint(options.kind, Number(options.deviceId)) }
            : {}),
          ...(onEndpointResolved
            ? {
                onEndpointResolved: (endpoint: IDeviceEndpoint) => {
                  onEndpointResolved(options.id, endpoint);
                },
              }
            : {}),
        });
        this.#devices[index].on('*', (payload: DeviceEvent) => this.#onEvent(payload));
      });
      return true;
    } catch (error) {
      console.log(error);
    }
  }

  async connection() {
    try {
      this.#list.forEach((_device, index: number) => {
        const device = this.#devices[index];
        if (!device) return;
        try {
          const result = device.connect();
          if (result instanceof Promise) {
            void result.catch(error => console.error('Device connection failed:', error));
          }
        } catch (error) {
          console.error('Device connection failed:', error);
        }
      });
      this.#isConnected = true;
    } catch (error) {
      console.log(error);
    }
  }

  disconnection() {
    try {
      this.#devices.forEach(device => {
        device.disconnect();
      });
      this.#devices = [];
      this.#isConnected = false;
      this.emit('disconnected');
    } catch (error) {
      console.log(error);
    }
  }

  getList() {
    const list: Array<{ id: number; uuid: string; legacyId: number; ip: string; name: string; list: unknown[]; enums: TProtocolEnums }> = [];
    this.#devices.forEach(device => {
      list.push({ id: device.id, uuid: device.uuid, legacyId: device.id, ip: device.ip, name: device.name, list: device.list, enums: device.enums })
    });
    return list
  }

  getEnums(find: string): TProtocolEnums | null {
    const device = this.#devices.find(device => device.name === find || device.ip === find);
    return device ? device.enums : null;
  }

  getState(find: string): Record<string, unknown> | null {
    const device = this.#devices.find(device => device.name === find || device.ip === find);
    return device ? device.getState() : null;
  }

  onSend(find: string, comm: string, data?: TDeviceCommandPayload) {
    const device = this.#devices.find(device => device.name === find || device.ip === find);
    if (device) {
      return device.send(comm, data);
    }
    return false
  }

  #find(find: string) {
    if (!find) return undefined;
    return this.#devices.find(device => device.uuid === find || device.ip === find || device.name === find);
  }

  onSendText(find: string, text: string) {
    const device = this.#find(find);
    return device ? device.sendText(text) : false;
  }

  onSendBinary(find: string, data: Buffer | Uint8Array) {
    const device = this.#find(find);
    return device ? device.sendBinary(data) : false;
  }
  onSendAll(comm: string, data?: TDeviceCommandPayload) {
    this.#devices.forEach(device => {
      device.send(comm, data);
    });
    return false
  }
}

export { Device, VuespDevices };
