import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { parseDashboard } from '@server/modules/devices/domain/dashboard.ts';
import { DeviceProtocol, type TProtocolEnums } from '@server/modules/devices/domain/protocols/deviceProtocol.ts';
import { deviceKindDefaultPort, type TDeviceCommandPayload, type TDeviceKind } from '@root/shared/device.ts';
import { errorMessage } from '@root/shared/errors.ts';

interface WebSocketClient {
  readyState: number;
  binaryType: string;
  on(event: string, listener: (...args: unknown[]) => void): this;
  send(data: WebSocket.RawData | string | Uint8Array, options?: { binary?: boolean }): void;
  close(): void;
  terminate(): void;
}

interface WebSocketConstructor {
  new (address: string, options?: WebSocket.ClientOptions): WebSocketClient;
  CLOSING: number;
}

interface HttpClient {
  get(options: { url: string }): Promise<{ data: unknown }>;
}

interface DeviceDependencies {
  WebSocketClass?: WebSocketConstructor;
  fetchClient?: HttpClient;
}

interface IDashboardListResult {
  list: unknown[];
  isAvailable: boolean;
}

interface IDeviceEndpoint {
  ip: string;
  port: number;
}

interface DeviceOptions {
  name?: string;
  uuid?: string;
  /** Numeric protocol id from the hub registry; used until INFO arrives. */
  deviceId?: number;
  /** Optional when `resolveEndpoint` is provided and the hub has no cached address yet. */
  ip?: string;
  kind?: TDeviceKind;
  port?: number;
  username?: string;
  password?: string;
  options?: WebSocket.ClientOptions;
  reconnectTime?: number;
  reconnectDelay?: number;
  maxReconnectDelay?: number;
  listRefreshTime?: number;
  /** Periodic INFO polling interval in ms; 0 disables polling. */
  infoRefreshTime?: number;
  /** Resolves the current ip/port from UDP discovery before every connection attempt. */
  resolveEndpoint?: () => Promise<IDeviceEndpoint | null>;
  onEndpointResolved?: (endpoint: IDeviceEndpoint) => void;
  /** Registry record id, forwarded with endpoint updates. */
  recordId?: number;
}

const HTTP_TIMEOUT_MS = 5_000;

// IPv6 literals must be wrapped in brackets inside URLs.
const formatHost = (ip: string): string => {
  if (ip.startsWith('[')) return ip;
  return ip.includes(':') ? `[${ip}]` : ip;
};

const basicAuthHeader = (username: string, password: string) =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type TMessageData = WebSocket.RawData | string;

const toBytes = (message: TMessageData): Buffer => {
  if (typeof message === 'string') return Buffer.from(message, 'utf8');
  if (Buffer.isBuffer(message)) return message;
  if (Array.isArray(message)) return Buffer.concat(message);
  if (message instanceof ArrayBuffer) return Buffer.from(new Uint8Array(message));
  const candidate: unknown = message;
  if (ArrayBuffer.isView(candidate)) {
    return Buffer.from(candidate.buffer, candidate.byteOffset, candidate.byteLength);
  }
  return Buffer.alloc(0);
};

const toArrayBuffer = (bytes: Buffer): ArrayBuffer => {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
};


const createHttpClient = (username: string, password: string): HttpClient => {
  const headers = username || password
    ? { Authorization: basicAuthHeader(username, password) }
    : undefined;

  return {
    async get({ url }) {
      // Vuesp 6.7 protects HTTP and WebSocket with HTTP Basic auth.
      const response = await globalThis.fetch(url, {
        ...(headers ? { headers } : {}),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Request failed with status ${response.status}`);

      const text = await response.text();
      try {
        return { data: JSON.parse(text) };
      } catch {
        return { data: text };
      }
    },
  };
};

class VuespDevice extends EventEmitter {
  #ip: string;
  #kind: TDeviceKind;
  #port: number;
  #httpBase: string;
  #ws: WebSocketClient | null;
  #WebSocket: WebSocketConstructor;
  #time: number;
  #name: string;
  #uuid: string;
  #deviceId: number;
  #list: unknown[];
  #fetch: HttpClient;
  #state: Record<string, unknown>;
  #address: string;
  #options: WebSocket.ClientOptions;
  #interval: ReturnType<typeof setInterval> | null;
  #isConnect: boolean;
  #reconnectTime: number;
  #reconnectDelay: number;
  #maxReconnectDelay: number;
  #reconnectAttempt: number;
  #reconnectTimer: ReturnType<typeof setTimeout> | null;
  #listRefreshTime: number;
  #listRefreshTimer: ReturnType<typeof setInterval> | null;
  #infoRefreshTime: number;
  #infoRefreshTimer: ReturnType<typeof setInterval> | null;
  #isRefreshingList: boolean;
  #listReady: boolean;
  #listRequestSeq: number;
  #isDashboardAvailable: boolean | null;
  #manualDisconnect: boolean;
  #resolveEndpoint?: () => Promise<IDeviceEndpoint | null>;
  #onEndpointResolved?: (endpoint: IDeviceEndpoint) => void;
  #recordId: number;
  #connectAttempt: number;
  #pendingConnect: Promise<boolean> | null;
  #protocol: DeviceProtocol;
  #defaultConfig: Record<string, unknown> | null = null;
  #defaultConfigLoaded = false;
  #protocolReady = false;
  #pendingFrames: ArrayBuffer[] = [];

  constructor(
    {
      name = '',
      uuid = '',
      deviceId,
      ip = '',
      kind = 'esp',
      port = deviceKindDefaultPort(kind),
      username = '',
      password = '',
      options = {},
      reconnectTime = 15000,
      reconnectDelay = 1000,
      maxReconnectDelay = 30000,
      listRefreshTime = 15000,
      infoRefreshTime = 10_000,
      resolveEndpoint,
      onEndpointResolved,
      recordId,
    }: DeviceOptions,
    { WebSocketClass = WebSocket, fetchClient }: DeviceDependencies = {},
  ) {
    if (!ip && !resolveEndpoint) throw new TypeError("'ip' is required!");
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new TypeError("'port' must be an integer between 1 and 65535");
    }
    super();
    this.#ip = ip;
    this.#kind = kind;
    this.#port = port;
    this.#httpBase = `http://${formatHost(ip)}:${port}`;
    this.#WebSocket = WebSocketClass;
    this.#ws = null;
    this.#name = name;
    this.#uuid = uuid;
    this.#deviceId = Number.isSafeInteger(deviceId) ? Number(deviceId) : -1;
    this.#time = Date.now();
    this.#list = [];
    this.#state = {};
    this.#fetch = fetchClient ?? createHttpClient(username, password);
    this.#protocol = new DeviceProtocol();
    this.#address = `ws://${formatHost(ip)}:${port}/esp`;
    this.#options = { ...options };
    if ((username || password) && !this.#options.headers) {
      this.#options.headers = { Authorization: basicAuthHeader(username, password) };
    }
    this.#interval = null;
    this.#isConnect = false;
    this.#reconnectTime = reconnectTime;
    this.#reconnectDelay = reconnectDelay;
    this.#maxReconnectDelay = maxReconnectDelay;
    this.#reconnectAttempt = 0;
    this.#reconnectTimer = null;
    this.#listRefreshTime = listRefreshTime;
    this.#listRefreshTimer = null;
    this.#infoRefreshTime = infoRefreshTime;
    this.#infoRefreshTimer = null;
    this.#isRefreshingList = false;
    this.#listReady = false;
    this.#listRequestSeq = 0;
    this.#isDashboardAvailable = null;
    this.#manualDisconnect = true;
    this.#resolveEndpoint = resolveEndpoint;
    this.#onEndpointResolved = onEndpointResolved;
    this.#recordId = Number.isSafeInteger(recordId) ? Number(recordId) : 0;
    this.#connectAttempt = 0;
    this.#pendingConnect = null;
  }

  get ip() {
    return this.#ip;
  }

  get kind() {
    return this.#kind;
  }

  get port() {
    return this.#port;
  }

  get name() {
    return this.#name;
  }

  get uuid() {
    return this.#uuid;
  }

  get recordId() {
    return this.#recordId;
  }

  get list() {
    return this.#list;
  }

  get enums(): TProtocolEnums {
    return this.#protocol.enums;
  }

  getState(): Record<string, unknown> {
    return this.#state;
  }

  get id(): number {
    const id = this.getInfo().id;
    // Before INFO arrives the registry id is the only stable identifier, so
    // events do not collapse into a shared `-1` bucket.
    return typeof id === 'number' ? id : this.#deviceId;
  }

  async #loadDefaultConfig() {
    if (this.#defaultConfigLoaded) return this.#defaultConfig;
    this.#defaultConfigLoaded = true;
    try {
      const { data } = await this.#fetch.get({ url: `${this.#httpBase}/default.json` });
      this.#defaultConfig = isRecord(data) ? data : null;
    } catch {
      this.#defaultConfig = null;
    }
    return this.#defaultConfig;
  }

  async onInit() {
    let definition: unknown;

    try {
      const config = await this.#loadDefaultConfig();
      definition = isRecord(config) ? config.struct : undefined;
      if (!definition) throw new Error('default.json has no struct');
    } catch (error) {
      this.#protocolReady = false;
      this.#onEvent('compatibility-warning', {
        reason: 'protocol-unavailable',
        message: 'No struct was found in /default.json; device data decoding is unavailable.',
      });
      console.warn(errorMessage(error));
      return;
    }

    try {
      this.#protocol.initialize(definition);
    } catch (error) {
      this.#protocolReady = false;
      this.#onEvent('error', error);
      return;
    }

    this.#protocolReady = true;
    this.#onEvent('init', true);

    const pendingFrames = this.#pendingFrames;
    this.#pendingFrames = [];
    for (const frame of pendingFrames) this.#decodeFrame(frame);

    this.send('INFO');
  }

  async loadFile(url: string) {
    try {
      return await this.#fetch.get({ url });
    } catch {
      // The dashboard file is optional on some firmware versions.
      return;
    }
  };

  async #fetchDashboard(): Promise<IDashboardListResult> {
    const customDashboard = await this.loadFile(`${this.#httpBase}/fs?file=/tmp/dashboard.json`);
    let dashboard = parseDashboard(customDashboard?.data);

    if (!dashboard) {
      const defaultConfig = await this.#loadDefaultConfig();
      dashboard = parseDashboard(defaultConfig);
    }

    return { list: dashboard ?? [], isAvailable: Boolean(dashboard) };
  }

  #applyDashboardWarning(isAvailable: boolean): void {
    if (isAvailable) {
      this.#isDashboardAvailable = true;
      return;
    }
    if (this.#isDashboardAvailable === false) return;
    this.#isDashboardAvailable = false;
    this.#onEvent('compatibility-warning', {
      reason: 'dashboard-unavailable',
      message: 'No valid JSON dashboard configuration was found; device dashboard is unavailable.',
    });
  }

  async onList() {
    const seq = ++this.#listRequestSeq;
    const { list, isAvailable } = await this.#fetchDashboard();
    if (seq !== this.#listRequestSeq) return;
    this.#list = list;
    this.#applyDashboardWarning(isAvailable);
  }

  async #loadDashboardList(emitChange: boolean, expectedWs: WebSocketClient): Promise<void> {
    const seq = ++this.#listRequestSeq;
    const { list, isAvailable } = await this.#fetchDashboard();
    if (seq !== this.#listRequestSeq) return;
    if (this.#ws !== expectedWs || !this.#isConnect) return;
    const previous = JSON.stringify(this.#list);
    this.#list = list;
    this.#applyDashboardWarning(isAvailable);
    if (emitChange && JSON.stringify(this.#list) !== previous) this.#onEvent('list');
    this.#listReady = true;
  }

  async #refreshList() {
    if (this.#isRefreshingList || !this.#listReady) return;
    const ws = this.#ws;
    if (!ws || !this.#isConnect || !this.#protocolReady) return;
    this.#isRefreshingList = true;
    try {
      await this.#loadDashboardList(true, ws);
    } catch (error) {
      this.#onEvent('error', error);
    } finally {
      if (this.#ws === ws) this.#isRefreshingList = false;
    }
  }

  get fetch() {
    return this.#fetch
  }

  getInfo(): Record<string, unknown> & { name: string; ip: string; uuid: string; time: number } {
    const info = isRecord(this.#state.INFO) ? this.#state.INFO : {};
    return { ...info, name: this.#name, ip: this.#ip, uuid: this.#uuid, time: this.#time };
  }

  #onEvent(event: string, data: unknown = {}) {
    const details = data instanceof Error ? { error: data } : data && typeof data === 'object' ? data : { data };
    const payload = { event, ...details, id: this.id, uuid: this.#uuid, legacyId: this.id, ip: this.#ip, name: this.#name };
    if (event === 'error' && this.listenerCount('error') === 0) {
      this.emit('*', payload);
      console.error(data instanceof Error ? data.message : data);
      return;
    }
    this.emit(event, payload);
    this.emit('*', payload);
  }

  #onPing() {
    const delta = new Date().getTime() - this.#time;
    this.#onEvent('ping', { key: 'PING', data: { delta } });
    this.#isConnect = delta < this.#reconnectTime;
    if (delta > this.#reconnectTime && this.#ws) this.#onReconnect();
  }

  #onOpen(ws: WebSocketClient, e: Event) {
    if (ws !== this.#ws || this.#manualDisconnect) return;
    this.#isConnect = true;
    this.#listReady = false;
    this.#isRefreshingList = false;
    this.#isDashboardAvailable = null;
    this.#time = Date.now();
    this.#reconnectAttempt = 0;
    // Liveness must not depend on `/default.json` or `/fs`:
    // a device that answers on the socket is online even while those files
    // are slow or missing.
    this.#onEvent('open', e);
    void this.#warmUp(ws);
  }

  async #warmUp(ws: WebSocketClient): Promise<void> {
    this.#listReady = false;
    try {
      await this.onInit();
      if (ws !== this.#ws) return;
      await this.#loadDashboardList(false, ws);
      if (ws === this.#ws) this.#onEvent('ready', true);
    } catch (error) {
      this.#onEvent('error', error);
    }
  }

  #onMessage(ws: WebSocketClient, message: TMessageData, isBinary?: boolean) {
    if (ws !== this.#ws) return;
    this.#time = new Date().getTime();
    this.#onEvent('raw', message);

    const bytes = toBytes(message);
    // Old callers/tests may omit the flag; strings were never binary frames.
    const binary = isBinary === undefined ? typeof message !== 'string' : isBinary;
    if (!binary) {
      const text = typeof message === 'string' ? message : bytes.toString('utf8');
      this.#onEvent('voice-text', { text });
      return;
    }
    if (bytes.length > 0 && bytes[0] === 0xFF) {
      if (bytes.length >= 2 && bytes[1] === 0x01) {
        this.#onEvent('voice-audio', { audio: Buffer.from(bytes.subarray(2)) });
      }
      return;
    }

    const frame = toArrayBuffer(bytes);
    if (!this.#protocolReady) {
      if (this.#pendingFrames.length < 64) this.#pendingFrames.push(frame);
      return;
    }

    this.#decodeFrame(frame);
  }

  #decodeFrame(message: ArrayBuffer) {
    try {
      const data = this.#protocol.decode(message);
      if (data) {
        const { object, key } = data;
        if (key === 'PING') return;
        this.#state[key] = object;
        this.#onEvent('message', { data: object, key });
      }
    } catch (error) {
      this.#onEvent('error', error);
    }
  }

  #onClose(ws: WebSocketClient, code: number, reason: Buffer) {
    if (ws !== this.#ws) return;
    this.#ws = null;
    this.#isConnect = false;
    this.#pendingFrames = [];
    this.#onEvent('close', { code, reason });
    this.#scheduleReconnect();
  }

  #onError(ws: WebSocketClient, error: Error) {
    if (ws !== this.#ws) return;
    this.#isConnect = false;
    this.#ws = null;
    this.#pendingFrames = [];
    this.#onEvent('error', error);
    ws.terminate();
    this.#scheduleReconnect();
  }

  #onReconnect() {
    const ws = this.#ws;
    if (!ws) return;
    this.#ws = null;
    this.#isConnect = false;
    this.#pendingFrames = [];
    ws.terminate();
    this.#scheduleReconnect();
  }

  #scheduleReconnect() {
    if (this.#manualDisconnect || this.#reconnectTimer) return;
    const delay = Math.min(this.#reconnectDelay * 2 ** this.#reconnectAttempt, this.#maxReconnectDelay);
    this.#reconnectAttempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = null;
      const result = this.connect();
      if (result instanceof Promise) {
        void result.catch(error => this.#onEvent('error', error));
      }
    }, delay);
    this.#reconnectTimer.unref?.();
    this.#onEvent('reconnect', { delay });
  }

  #applyEndpoint(endpoint: IDeviceEndpoint) {
    const changed = endpoint.ip !== this.#ip || endpoint.port !== this.#port;
    this.#ip = endpoint.ip;
    this.#port = endpoint.port;
    this.#httpBase = `http://${formatHost(endpoint.ip)}:${endpoint.port}`;
    this.#address = `ws://${formatHost(endpoint.ip)}:${endpoint.port}/esp`;
    if (changed) this.#onEndpointResolved?.({ ip: endpoint.ip, port: endpoint.port });
  }

  async #connectWithResolver(attempt: number): Promise<boolean> {
    const resolver = this.#resolveEndpoint;
    if (!resolver) return this.#openSocket();
    let endpoint: IDeviceEndpoint | null;
    try {
      endpoint = await resolver();
    } catch (error) {
      if (attempt !== this.#connectAttempt || this.#manualDisconnect) return false;
      this.#onEvent('error', error);
      this.#scheduleReconnect();
      return false;
    }
    // disconnect() or a newer attempt invalidated this resolution.
    if (attempt !== this.#connectAttempt || this.#manualDisconnect) return false;
    if (
      !endpoint
      || !endpoint.ip
      || !Number.isInteger(endpoint.port)
      || endpoint.port < 1
      || endpoint.port > 65535
    ) {
      this.#scheduleReconnect();
      return false;
    }
    this.#applyEndpoint(endpoint);
    if (attempt !== this.#connectAttempt || this.#manualDisconnect) return false;
    return this.#openSocket();
  }

  #openSocket(): boolean {
    if (this.#ws && this.#ws.readyState < this.#WebSocket.CLOSING) return true;
    try {
      const ws = new this.#WebSocket(this.#address, this.#options);
      this.#ws = ws;
      ws.binaryType = 'arraybuffer';
      ws.on('open', event => this.#onOpen(ws, event as Event));
      ws.on('message', (message, isBinary) => this.#onMessage(
        ws,
        message as TMessageData,
        isBinary === undefined ? undefined : Boolean(isBinary),
      ));
      ws.on('close', (code, reason) => this.#onClose(ws, code as number, reason as Buffer));
      ws.on('error', error => this.#onError(ws, error as Error));
      if (!this.#interval) this.#interval = setInterval(this.#onPing.bind(this), 1000);
      if (!this.#listRefreshTimer && this.#listRefreshTime > 0) {
        this.#listRefreshTimer = setInterval(() => {
          void this.#refreshList();
        }, this.#listRefreshTime);
        this.#listRefreshTimer.unref?.();
      }
      if (!this.#infoRefreshTimer && this.#infoRefreshTime > 0) {
        this.#infoRefreshTimer = setInterval(() => {
          if (this.#isConnect && this.#ws) this.send('INFO');
        }, this.#infoRefreshTime);
        this.#infoRefreshTimer.unref?.();
      }
      this.#time = Date.now();
      return true;
    } catch (error) {
      this.#onEvent('error', error);
      this.#scheduleReconnect();
      return false;
    }
  }

  getStatus() {
    return {
      time: this.#time,
      ip: this.#ip,
      uuid: this.#uuid,
    };
  }

  connect(): boolean | Promise<boolean> {
    this.#manualDisconnect = false;
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    if (this.#ws && this.#ws.readyState < this.#WebSocket.CLOSING) {
      return this.#resolveEndpoint ? Promise.resolve(true) : true;
    }
    if (!this.#resolveEndpoint) return this.#openSocket();
    if (this.#pendingConnect) return this.#pendingConnect;
    const attempt = ++this.#connectAttempt;
    const pending = this.#connectWithResolver(attempt).finally(() => {
      if (this.#pendingConnect === pending) this.#pendingConnect = null;
    });
    this.#pendingConnect = pending;
    return pending;
  }

  disconnect() {
    this.#manualDisconnect = true;
    this.#connectAttempt += 1;
    this.#pendingConnect = null;
    this.#isConnect = false;
    this.#listReady = false;
    this.#isRefreshingList = false;
    this.#listRequestSeq += 1;
    this.#pendingFrames = [];
    if (this.#interval) clearInterval(this.#interval);
    this.#interval = null;
    if (this.#listRefreshTimer) clearInterval(this.#listRefreshTimer);
    this.#listRefreshTimer = null;
    if (this.#infoRefreshTimer) clearInterval(this.#infoRefreshTimer);
    this.#infoRefreshTimer = null;
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#reconnectTimer = null;
    const ws = this.#ws;
    this.#ws = null;
    if (ws && ws.readyState < this.#WebSocket.CLOSING) ws.close();
    this.#onEvent('close', { manual: true });
    return true;
  }

  send(comm: string, data?: TDeviceCommandPayload) {
    if (this.#isConnect && this.#ws) {
      const buffer = this.#protocol.encode(comm, data);
      if (buffer) {
        this.#ws.send(buffer);
        return true;
      }
    }
    return false;
  }

  sendText(text: string): boolean {
    const ws = this.#ws;
    if (!this.#isConnect || !ws || ws.readyState !== 1) return false;
    try {
      ws.send(text);
      return true;
    } catch {
      return false;
    }
  }

  sendBinary(data: Buffer | Uint8Array): boolean {
    const ws = this.#ws;
    if (!this.#isConnect || !ws || ws.readyState !== 1) return false;
    try {
      ws.send(data, { binary: true });
      return true;
    } catch {
      return false;
    }
  }
}

export default VuespDevice;
