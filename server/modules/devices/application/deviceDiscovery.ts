import dgram from 'node:dgram';
import { DEVICE_DISCOVERY_PORT, type IDiscoveredDevice, type TDeviceKind } from '@root/shared/device.ts';
import { errorMessage } from '@root/shared/errors.ts';
import { decodeVuespAnnouncement } from '@server/modules/devices/domain/protocols/vuespDiscovery.ts';

export interface IDeviceEndpoint {
  ip: string;
  port: number;
}

export interface IDeviceDiscoveryOptions {
  port?: number;
  /** How long a cached announce is considered fresh enough to resolve immediately. */
  cacheTtlMs?: number;
  onUpdate?: (device: IDiscoveredDevice) => void;
}

interface IDiscoveredEntry {
  device: IDiscoveredDevice;
  lastSeen: number;
}

interface IResolveWaiter {
  key: string;
  resolve: (endpoint: IDeviceEndpoint | null) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface IScanCollector {
  devices: Map<string, IDiscoveredDevice>;
  finish: (autoStop?: boolean) => void;
}

const DEFAULT_CACHE_TTL_MS = 12_000;
const endpointKey = (kind: TDeviceKind, deviceId: number | string) => `${kind}:${deviceId}`;

/**
 * Single long-lived UDP listener for Vuesp device announces. It keeps the
 * latest known endpoint per kind + deviceId, answers endpoint lookups for
 * connecting devices and collects short scan windows for the API.
 */
export class DeviceDiscovery {
  #port: number;
  #boundPort: number | null = null;
  #cacheTtlMs: number;
  #onUpdate?: (device: IDiscoveredDevice) => void;
  #socket: dgram.Socket | null = null;
  #starting: Promise<void> | null = null;
  #started = false;
  #devices = new Map<string, IDiscoveredEntry>();
  #waiters = new Set<IResolveWaiter>();
  #scans = new Set<IScanCollector>();

  constructor({ port = DEVICE_DISCOVERY_PORT, cacheTtlMs = DEFAULT_CACHE_TTL_MS, onUpdate }: IDeviceDiscoveryOptions = {}) {
    this.#port = port;
    this.#cacheTtlMs = cacheTtlMs;
    this.#onUpdate = onUpdate;
  }

  get port(): number {
    return this.#boundPort ?? this.#port;
  }

  get isListening(): boolean {
    return this.#socket !== null;
  }

  async start(): Promise<void> {
    this.#started = true;
    await this.#ensureSocket();
  }

  async stop(): Promise<void> {
    this.#started = false;
    if (this.#starting) {
      try {
        await this.#starting;
      } catch {
        // A failed bind is already logged and must not block shutdown.
      }
    }
    const socket = this.#socket;
    this.#socket = null;
    this.#boundPort = null;
    for (const waiter of this.#waiters) {
      clearTimeout(waiter.timer);
      waiter.resolve(null);
    }
    this.#waiters.clear();
    for (const scan of [...this.#scans]) scan.finish();
    if (!socket) return;
    await new Promise<void>(resolve => {
      try {
        socket.close(() => resolve());
      } catch {
        resolve();
      }
    });
  }

  #ensureSocket(): Promise<void> {
    if (this.#socket) return Promise.resolve();
    if (this.#starting) return this.#starting;
    const starting = this.#bind().finally(() => {
      if (this.#starting === starting) this.#starting = null;
    });
    this.#starting = starting;
    return starting;
  }

  #bind(): Promise<void> {
    return new Promise(resolve => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.#socket = socket;
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      socket.on('message', (message, remote) => this.#handleMessage(message, remote.address));
      socket.on('error', error => {
        console.warn(`Device discovery socket error: ${errorMessage(error)}`);
        if (this.#socket === socket) {
          this.#socket = null;
          this.#boundPort = null;
        }
        try {
          socket.close();
        } catch {
          // Socket may already be closed.
        }
        settle();
      });
      socket.bind(this.#port, () => {
        if (this.#socket !== socket) {
          settle();
          return;
        }
        const address = socket.address();
        this.#boundPort = typeof address === 'object' ? address.port : this.#port;
        settle();
      });
    });
  }

  #handleMessage(message: Buffer, address: string): void {
    let device: IDiscoveredDevice | null;
    try {
      device = decodeVuespAnnouncement(message, address);
    } catch {
      return;
    }
    if (!device) return;

    const key = endpointKey(device.kind, device.deviceId);
    const now = Date.now();
    this.#devices.set(key, { device, lastSeen: now });
    for (const scan of this.#scans) scan.devices.set(key, device);
    for (const waiter of [...this.#waiters]) {
      if (waiter.key !== key) continue;
      this.#waiters.delete(waiter);
      clearTimeout(waiter.timer);
      waiter.resolve({ ip: device.ip, port: device.port });
    }
    this.#onUpdate?.(device);
  }

  async scan(durationMs = 9000): Promise<IDiscoveredDevice[]> {
    const temporary = !this.#started && !this.#socket && !this.#starting;
    await this.#ensureSocket();
    if (!this.#socket) return [];
    return new Promise(resolve => {
      let done = false;
      const collector: IScanCollector = {
        devices: new Map(),
        finish: (autoStop = false) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          this.#scans.delete(collector);
          resolve([...collector.devices.values()]);
          if (autoStop && temporary && !this.#started) void this.stop();
        },
      };
      this.#scans.add(collector);
      const timer = setTimeout(() => collector.finish(true), Math.max(0, durationMs));
    });
  }

  resolve(kind: TDeviceKind, deviceId: number, timeoutMs = 4000): Promise<IDeviceEndpoint | null> {
    const key = endpointKey(kind, deviceId);
    const cached = this.#devices.get(key);
    if (cached && Date.now() - cached.lastSeen <= this.#cacheTtlMs) {
      return Promise.resolve({ ip: cached.device.ip, port: cached.device.port });
    }
    if (timeoutMs <= 0) return Promise.resolve(null);
    return new Promise(resolve => {
      const waiter: IResolveWaiter = {
        key,
        resolve,
        timer: setTimeout(() => {
          this.#waiters.delete(waiter);
          resolve(null);
        }, timeoutMs),
      };
      this.#waiters.add(waiter);
    });
  }
}
