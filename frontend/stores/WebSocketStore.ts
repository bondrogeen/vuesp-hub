import { defineStore } from 'pinia';
import { markRaw } from 'vue';
import { io } from 'socket.io-client';
import type {
  IDeviceCommand,
  IDeviceEventPayload,
  IDeviceListItem,
  IObjectDevice,
  IObjectEntity,
  TTargetedDeviceCommand,
} from '@/types';
import { isDeviceEventPayload, isRecordValue } from '@root/shared/device.ts';
import { isServiceStatusPayload } from '@root/shared/socket.ts';
import type { TDeviceSocketAcknowledgement } from '@root/shared/socket.ts';
import { transformAndroidState } from '@/utils/androidState.ts';
import { clearSession } from '@/utils/auth.ts';
import { translate } from '@/i18n/index.ts';

type DeviceTelemetry = {
  [key: string]: unknown;
};
type DeviceState = Record<string, DeviceTelemetry>;
type RawDeviceEvent = IDeviceEventPayload & { at: number };

export type TDeviceMain = {
  ports: Record<string, Record<string, unknown>>;
  dallas: Record<string, Record<string, unknown>>;
  slots: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
};

const emptyMain = (): TDeviceMain => ({ ports: {}, dallas: {}, slots: {} });

const dallasAddress = (data: Record<string, unknown>): string => {
  const { address } = data;
  if (!Array.isArray(address)) return String(address ?? '');
  return address.map(value => (typeof value === 'number' && value < 16 ? `0${value.toString(16)}` : Number(value).toString(16))).join('');
};

const getSnapshotKey = (payload: IDeviceEventPayload): string | null => {
  const id = typeof payload.id === 'number' && Number.isInteger(payload.id) && payload.id >= 0 && payload.id <= 0xffffffff
    ? payload.id
    : payload.legacyId;
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || id > 0xffffffff) return null;
  return id.toString(16).toUpperCase().padStart(8, '0');
};

const snapshotSection = (snapshot: Record<string, unknown>, name: string): Record<string, unknown> => {
  const current = snapshot[name];
  if (isRecordValue(current)) return current;
  const section: Record<string, unknown> = {};
  snapshot[name] = section;
  return section;
};

const applySnapshotEntry = (snapshot: Record<string, unknown>, name: string, data: unknown): void => {
  if (name === 'androidstate') {
    snapshot.state = isRecordValue(data) ? transformAndroidState(data) : data;
    delete snapshot.ports;
    delete snapshot.device;
    return;
  }
  if ((name === 'port' || name === 'device') && Object.hasOwn(snapshot, 'state')) return;
  if (isRecordValue(data)) {
    if (name === 'port') snapshotSection(snapshot, 'ports')[String(data.gpio ?? 0)] = data;
    else if (name === 'dallas') snapshotSection(snapshot, 'dallas')[dallasAddress(data)] = data;
    else if (name === 'message') snapshotSection(snapshot, 'slots')[String(data.index ?? 0)] = data;
    else snapshot[name] = data;
    return;
  }
  snapshot[name] = data;
};

interface StatusAck {
  status?: string;
  message?: string;
}

interface ListAck extends StatusAck {
  list?: IDeviceListItem[];
}

interface RunningAck {
  running?: boolean;
}

export const useWebSocketStore = defineStore('websocketstore', {
  state: () => ({
    socket: null as ReturnType<typeof io> | null,
    isInitializing: false,
    connectionError: '',
    serviceRunning: false,
    info: {} as Record<string, unknown>,
    devices: {} as DeviceState,
    mains: {} as Record<string, TDeviceMain>,
    deviceSnapshots: {} as Record<string, Record<string, unknown>>,
    events: [] as RawDeviceEvent[],
    list: [] as IDeviceListItem[],
    objectDevices: {} as Record<string, IObjectDevice>,
  }),
  actions: {
    connect() {
      if (this.socket) return this.socket;

      const socket = markRaw(io({ transports: ['websocket'], path: '/ws/device' }));
      this.bindSocket(socket);
      return socket;
    },

    bindSocket(socket: ReturnType<typeof io>): void {
      this.socket = socket;
      socket.on('connect', () => this.initializeConnection());
      socket.on('service:status', (data: unknown) => {
        if (!isServiceStatusPayload(data)) return;
        this.serviceRunning = data.running;
        if (!data.running) this.mains = {};
      });
      socket.on('device:data', (data: unknown) => this.onData(data));
      socket.on('objects:snapshot', (data: unknown) => this.onObjectsSnapshot(data));
      socket.on('objects:device', (data: unknown) => this.onObjectDevice(data));
      socket.on('objects:entity', (data: unknown) => this.onObjectEntity(data));
      socket.on('service:error', (error: unknown) => console.error(error));
      socket.on('connect_error', (error: Error) => {
        if (/unauthorized|jwt|token/i.test(error.message)) {
          clearSession();
          if (typeof window !== 'undefined' && window.location.pathname !== '/auth/login/') {
            window.location.assign('/auth/login/');
          }
        }
      });
    },

    disconnect(): void {
      this.socket?.disconnect();
      this.socket = null;
    },

    async initializeConnection(): Promise<void> {
      if (this.isInitializing) return;
      this.isInitializing = true;
      this.connectionError = '';
      try {
        if (!(await this.statusService())) await this.startService();
        await this.getList();
      } catch (error) {
        this.connectionError = error instanceof Error ? error.message : String(error);
      } finally {
        this.isInitializing = false;
      }
    },

    onObjectsSnapshot(payload: unknown): void {
      if (!isRecordValue(payload) || !Array.isArray(payload.devices)) return;
      const devices: Record<string, IObjectDevice> = {};
      for (const item of payload.devices) {
        if (!isRecordValue(item) || typeof item.deviceId !== 'string' || !Array.isArray(item.entities)) continue;
        devices[item.deviceId] = item as unknown as IObjectDevice;
      }
      this.objectDevices = devices;
    },

    onObjectDevice(payload: unknown): void {
      if (!isRecordValue(payload) || !isRecordValue(payload.device)) return;
      const device = payload.device as unknown as IObjectDevice;
      if (typeof device.deviceId !== 'string') return;
      this.objectDevices[device.deviceId] = device;
    },

    onObjectEntity(payload: unknown): void {
      if (!isRecordValue(payload) || typeof payload.deviceId !== 'string') return;
      const device = this.objectDevices[payload.deviceId];
      if (!device || !isRecordValue(payload.entity)) return;
      const entity = payload.entity as unknown as IObjectEntity;
      if (typeof entity.key !== 'string') return;
      const next = device.entities.filter(item => item.key !== entity.key);
      next.push(entity);
      this.objectDevices[payload.deviceId] = { ...device, entities: next };
    },

    setObjectDevices(devices: IObjectDevice[]): void {
      const map: Record<string, IObjectDevice> = {};
      for (const device of devices) map[device.deviceId] = device;
      this.objectDevices = map;
    },

    onData(payload: unknown): void {
      if (!isDeviceEventPayload(payload)) return;
      this.events.push({ ...payload, at: Date.now() });
      if (this.events.length > 200) this.events.splice(0, this.events.length - 200);

      const { event, data, id, key } = payload;
      const stateKey = payload.ip || String(id);
      const main = (this.mains[stateKey] ??= emptyMain());

      if (event === 'ping' && isRecordValue(data)) main.ping = data;

      if (event === 'message' && key) {
        const name = key.toLowerCase();
        if (isRecordValue(data)) {
          if (name === 'port') main.ports[String(data.gpio ?? 0)] = data;
          else if (name === 'dallas') main.dallas[dallasAddress(data)] = data;
          else if (name === 'message') main.slots[String(data.index ?? 0)] = data;
          else main[name] = data;
        } else {
          main[name] = data;
        }

        const snapshotKey = getSnapshotKey(payload);
        if (snapshotKey) {
          const snapshot = (this.deviceSnapshots[snapshotKey] ??= {});
          applySnapshotEntry(snapshot, name, data);
        }
      }

      if (!key) return;
      // UUID or IP stays stable before INFO arrives; the numeric protocol id
      // is `-1` until then and would merge unrelated devices into one bucket.
      const deviceKey = payload.uuid || payload.ip || String(id);
      if (!deviceKey) return;
      if (!Object.hasOwn(this.devices, deviceKey)) {
        this.devices[deviceKey] = {}
      }
      this.devices[deviceKey][key] = data
    },

    clearEvents(): void {
      this.events = [];
    },

    deleteSnapshotPath(pathParts: string[]): void {
      if (!pathParts.length) return;
      const parts = pathParts[0] === 'devices' ? pathParts.slice(1) : [...pathParts];
      if (!parts.length) {
        this.deviceSnapshots = {};
        return;
      }

      let current: unknown = this.deviceSnapshots;
      for (const part of parts.slice(0, -1)) {
        if (Array.isArray(current)) {
          const index = Number(part);
          if (!Number.isInteger(index) || index < 0 || index >= current.length) return;
          current = current[index];
          continue;
        }
        if (!isRecordValue(current) || !Object.hasOwn(current, part)) return;
        current = current[part];
      }

      const last = parts[parts.length - 1];
      if (Array.isArray(current)) {
        const index = Number(last);
        if (!Number.isInteger(index) || index < 0 || index >= current.length) return;
        current.splice(index, 1);
        return;
      }
      if (!isRecordValue(current) || !Object.hasOwn(current, last)) return;
      delete current[last];
    },

    sendDevice({ ip, name, comm, data }: TTargetedDeviceCommand, done?: (ack: TDeviceSocketAcknowledgement) => void): void {
      const socket = this.socket;
      if (!socket?.connected) {
        done?.({ status: 'error', message: 'Device service is not connected' });
        return;
      }

      socket.emit('device:send', { ip, name, comm, data }, (ack: TDeviceSocketAcknowledgement) => done?.(ack));
    },

    sendDeviceAll({ comm, data }: IDeviceCommand): void {
      const socket = this.socket;
      if (!socket?.connected) return;

      socket.emit('device:sendAll', { comm, data });
    },
    onSend(comm: string, data?: IDeviceCommand['data']): void {
      this.sendDeviceAll({ comm, data });
    },
    getList() {
      return new Promise<IDeviceListItem[]>((resolve, reject) => {
        if (!this.socket?.connected) return reject(new Error(translate('errors.deviceServiceNotConnected')));
        this.socket.timeout(5000).emit('device:list', {}, (error: Error | null, response?: ListAck) => {
          if (error) return reject(error);
          const { status, list, message } = response ?? {};
          if (status === 'success' && list) {
            this.list = list;
            resolve(list);
          } else {
            reject(new Error(message || translate('errors.loadList')));
          }
        });
      });
    },

    startService() {
      return new Promise<{ status: string }>((resolve, reject) => {
        if (!this.socket?.connected) return reject(new Error(translate('errors.deviceServiceNotConnected')));
        this.socket.timeout(5000).emit('service:start', {}, (error: Error | null, response?: StatusAck) => {
          if (error) return reject(error);
          if (response?.status === 'success') {
            this.serviceRunning = true;
            void this.getList().catch(() => undefined);
            resolve({ status: 'success' });
          } else reject(new Error(response?.message || translate('errors.startService')));
        });
      });
    },

    stopService() {
      return new Promise<{ status: string }>((resolve, reject) => {
        if (!this.socket?.connected) return reject(new Error(translate('errors.deviceServiceNotConnected')));
        this.socket.timeout(5000).emit('service:stop', {}, (error: Error | null, response?: StatusAck) => {
          if (error) return reject(error);
          if (response?.status === 'success') {
            this.serviceRunning = false;
            resolve({ status: 'success' });
          } else reject(new Error(response?.message || translate('errors.stopService')));
        });
      });
    },

    statusService() {
      return new Promise<boolean>((resolve, reject) => {
        if (!this.socket?.connected) return reject(new Error(translate('errors.deviceServiceNotConnected')));
        this.socket.timeout(5000).emit('service:get-status', {}, (error: Error | null, response?: RunningAck) => {
          if (error) return reject(error);
          if (typeof response?.running === 'boolean') {
            this.serviceRunning = response.running;
            resolve(response.running);
          } else reject(new Error(translate('errors.readServiceStatus')));
        });
      });
    },

    async restartService() {
      if (await this.statusService()) await this.stopService();
      return this.startService();
    }
  },
  getters: {
    // isConnect: () => useWebSocket()?.isConnect || false,
  },
});
