import { errorMessage } from '@root/shared/errors.ts';

export type TEngineState = 'stopped' | 'starting' | 'running' | 'stopping' | 'error';

export interface IEngineStatus {
  state: TEngineState;
  host: string;
  port: number;
  url: string;
  startedAt: number | null;
  lastError: string | null;
}

export interface IHubLifecycle {
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface IEngineLogger {
  info(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

export interface IHubEngineOptions {
  createHub: () => IHubLifecycle | Promise<IHubLifecycle>;
  host: string;
  port: number;
  stopTimeoutMs?: number;
  logger?: IEngineLogger;
  now?: () => number;
}

export type TEngineStatusListener = (status: IEngineStatus) => void;

export interface IHubEngine {
  start(): Promise<void>;
  stop(): Promise<void>;
  restart(): Promise<void>;
  getStatus(): IEngineStatus;
  subscribe(listener: TEngineStatusListener): () => void;
}

interface IStatusPatch {
  startedAt?: number | null;
  lastError?: string | null;
}

const DEFAULT_STOP_TIMEOUT_MS = 5_000;

const defaultLogger: IEngineLogger = {
  info: (...args) => console.info(...args),
  error: (...args) => console.error(...args),
};

const formatUrl = (host: string, port: number): string => `http://${host.includes(':') && !host.startsWith('[') ? `[${host}]` : host}:${port}`;

/**
 * Owns the hub lifecycle independently of Electron. Every start builds a new
 * hub instance, and transitions are serialized so menu actions cannot overlap.
 */
export class HubEngine implements IHubEngine {
  private readonly createHub: IHubEngineOptions['createHub'];
  private readonly host: string;
  private readonly port: number;
  private readonly url: string;
  private readonly stopTimeoutMs: number;
  private readonly logger: IEngineLogger;
  private readonly now: () => number;
  private readonly listeners = new Set<TEngineStatusListener>();
  private state: TEngineState = 'stopped';
  private hub: IHubLifecycle | undefined;
  private startedAt: number | null = null;
  private lastError: string | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: IHubEngineOptions) {
    this.createHub = options.createHub;
    this.host = options.host;
    this.port = options.port;
    this.url = formatUrl(options.host, options.port);
    this.stopTimeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
    this.logger = options.logger ?? defaultLogger;
    this.now = options.now ?? (() => Date.now());
  }

  getStatus(): IEngineStatus {
    return {
      state: this.state,
      host: this.host,
      port: this.port,
      url: this.url,
      startedAt: this.startedAt,
      lastError: this.lastError,
    };
  }

  subscribe(listener: TEngineStatusListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): Promise<void> {
    return this.enqueue(() => this.startInternal());
  }

  stop(): Promise<void> {
    return this.enqueue(() => this.stopInternal());
  }

  restart(): Promise<void> {
    return this.enqueue(async () => {
      await this.stopInternal();
      await this.startInternal();
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const result = this.queue.then(task, task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async startInternal(): Promise<void> {
    if (this.state === 'running' || this.state === 'starting') return;

    if (this.hub) {
      const staleHub = this.hub;
      this.hub = undefined;
      await this.disposeHub(staleHub, 'stale');
    }

    this.updateState('starting', { startedAt: null, lastError: null });
    let hub: IHubLifecycle | undefined;
    try {
      hub = await this.createHub();
      this.hub = hub;
      await hub.start();
      this.updateState('running', { startedAt: this.now(), lastError: null });
      this.logger.info(`Vuesp hub started at ${this.url}`);
    } catch (error) {
      const message = errorMessage(error);
      this.logger.error('Vuesp hub start failed:', error);
      const failedHub = this.hub ?? hub;
      this.hub = undefined;
      if (failedHub) await this.disposeHub(failedHub, 'failed start');
      this.updateState('error', { startedAt: null, lastError: message });
    }
  }

  private async stopInternal(): Promise<void> {
    if (this.state === 'stopped') return;

    const hub = this.hub;
    this.hub = undefined;
    if (!hub) {
      this.updateState('stopped', { startedAt: null, lastError: null });
      return;
    }

    this.updateState('stopping');
    try {
      await this.stopHubWithTimeout(hub);
      this.updateState('stopped', { startedAt: null, lastError: null });
      this.logger.info('Vuesp hub stopped');
    } catch (error) {
      const message = errorMessage(error);
      this.logger.error('Vuesp hub stop failed:', error);
      this.updateState('error', { startedAt: null, lastError: message });
    }
  }

  private async disposeHub(hub: IHubLifecycle, reason: string): Promise<void> {
    try {
      await this.stopHubWithTimeout(hub);
    } catch (error) {
      this.logger.error(`Vuesp hub cleanup after ${reason} failed:`, error);
    }
  }

  private stopHubWithTimeout(hub: IHubLifecycle): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error('IHub shutdown timed out'));
      }, this.stopTimeoutMs);
      hub.stop().then(
        () => {
          clearTimeout(timer);
          resolve();
        },
        error => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  private updateState(state: TEngineState, patch: IStatusPatch = {}): void {
    this.state = state;
    if ('startedAt' in patch) this.startedAt = patch.startedAt ?? null;
    if ('lastError' in patch) this.lastError = patch.lastError ?? null;
    this.notify();
  }

  private notify(): void {
    const status = this.getStatus();
    for (const listener of [...this.listeners]) {
      try {
        listener(status);
      } catch (error) {
        this.logger.error('Vuesp hub status listener failed:', error);
      }
    }
  }
}
