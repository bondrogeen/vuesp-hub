import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, test } from 'node:test';
import type WebSocket from 'ws';
import VuespStruct from 'vuesp-struct';

import Device from '@server/modules/devices/application/vuespDevice.ts';
import type { IDeviceEventPayload } from '@root/shared/device.ts';

const devices: Device[] = [];

class FakeWebSocket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  address: string;
  options: WebSocket.ClientOptions | undefined;
  readyState: number;
  binaryType = 'arraybuffer';
  sent: WebSocket.RawData[] = [];
  sentOptions: Array<{ binary?: boolean } | undefined> = [];

  constructor(address: string, options?: WebSocket.ClientOptions) {
    super();
    this.address = address;
    this.options = options;
    this.readyState = FakeWebSocket.CONNECTING;
    FakeWebSocket.instances.push(this);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit('close', 1000, Buffer.alloc(0));
  }

  terminate() {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit('close', 1006, Buffer.alloc(0));
  }

  send(data: WebSocket.RawData | string | Uint8Array, options?: { binary?: boolean }) {
    this.sent.push(data as WebSocket.RawData);
    this.sentOptions.push(options);
  }
}

const delay = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));

afterEach(() => {
  for (const device of devices.splice(0)) device.disconnect();
  FakeWebSocket.instances = [];
});

test('connect is idempotent and retries a closed connection with backoff', async () => {
  const device = new Device(
    { ip: '192.0.2.10', reconnectDelay: 10, maxReconnectDelay: 20 },
    { WebSocketClass: FakeWebSocket },
  );
  devices.push(device);
  const reconnectEvents: number[] = [];
  device.on('*', payload => {
    if (payload.event === 'reconnect') reconnectEvents.push(payload.delay);
  });

  assert.equal(device.connect(), true);
  assert.equal(device.connect(), true);
  assert.equal(FakeWebSocket.instances.length, 1);

  FakeWebSocket.instances[0].emit('close', 1006, Buffer.alloc(0));
  assert.deepEqual(reconnectEvents, [10]);
  await delay(15);
  assert.equal(FakeWebSocket.instances.length, 2);

  FakeWebSocket.instances[1].emit('close', 1006, Buffer.alloc(0));
  assert.deepEqual(reconnectEvents, [10, 20]);
  await delay(25);
  assert.equal(FakeWebSocket.instances.length, 3);
});

test('disconnect cancels pending retries and is safe before a connection exists', async () => {
  const device = new Device(
    { ip: '192.0.2.11', reconnectDelay: 10, maxReconnectDelay: 20 },
    { WebSocketClass: FakeWebSocket },
  );
  devices.push(device);

  assert.equal(device.disconnect(), true);
  device.connect();
  FakeWebSocket.instances[0].emit('close', 1006, Buffer.alloc(0));
  assert.equal(device.disconnect(), true);

  await delay(25);
  assert.equal(FakeWebSocket.instances.length, 1);
});

test('device transport encodes INFO and forwards declared device state without interpreting it', async () => {
  const definition = {
    enums: { KEY: { INFO: 0, CUSTOM: 1 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
        { name: 'firmware', type: 'uint8_t', dimensions: [3] },
      ],
      Custom: [
        { name: 'key', type: 'uint8_t' },
        { name: 'value', type: 'uint16_t' },
      ],
    },
  };
  const device = new Device(
    { ip: '192.0.2.12', reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.endsWith('/default.json')) return { data: { struct: definition, dashboard: [], menu: [] } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);
  const events: IDeviceEventPayload[] = [];
  device.on('*', payload => {
    if (payload.event === 'message') events.push(payload);
  });

  device.connect();
  const socket = FakeWebSocket.instances[0];
  socket.emit('open', {});
  await delay(5);

  assert.equal(socket.sent.length, 1);
  assert.ok(socket.sent[0] instanceof ArrayBuffer);
  // Запрос — только ключ: полная структура означала бы запись в устройство.
  assert.deepEqual([...(new Uint8Array(socket.sent[0] as ArrayBuffer))], [0]);

  const encoder = new VuespStruct();
  encoder.init(definition);
  const stateFrame = encoder.set('CUSTOM', { value: 271 });
  assert.ok(stateFrame);
  socket.emit('message', stateFrame);
  assert.equal(events.length, 1);
  assert.equal(events[0].key, 'CUSTOM');
  assert.deepEqual(events[0].data, { key: 1, value: 271 });
});

test('device transport retries after a socket error and ignores later events from the stale socket', async () => {
  const definition = {
    enums: { KEY: { INFO: 0, CUSTOM: 1 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
      Custom: [
        { name: 'key', type: 'uint8_t' },
        { name: 'value', type: 'uint16_t' },
      ],
    },
  };
  let fetchCalls = 0;
  const device = new Device(
    { ip: '192.0.2.13', reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          fetchCalls += 1;
          if (url.endsWith('/default.json')) return { data: { struct: definition, dashboard: [], menu: [] } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);
  const messages: IDeviceEventPayload[] = [];
  const reconnects: number[] = [];
  device.on('*', payload => {
    if (payload.event === 'message') messages.push(payload);
    if (payload.event === 'reconnect') reconnects.push(payload.delay);
  });

  device.connect();
  const staleSocket = FakeWebSocket.instances[0];
  const originalError = console.error;
  console.error = () => {};
  try {
    staleSocket.emit('error', new Error('socket dropped'));
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(reconnects, [10]);
  await delay(15);
  assert.equal(FakeWebSocket.instances.length, 2);

  const currentSocket = FakeWebSocket.instances[1];
  staleSocket.emit('open', {});
  staleSocket.emit('message', new ArrayBuffer(4));
  assert.equal(fetchCalls, 0);
  assert.equal(messages.length, 0);

  currentSocket.emit('open', {});
  await delay(5);
  assert.equal(fetchCalls, 2);

  const encoder = new VuespStruct();
  encoder.init(definition);
  const currentFrame = encoder.set('CUSTOM', { value: 73 });
  assert.ok(currentFrame);
  currentSocket.emit('message', currentFrame);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].data, { key: 1, value: 73 });
});

test('device transport does not send INFO when the device protocol definition is malformed', async () => {
  const device = new Device(
    { ip: '192.0.2.14', reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.endsWith('/default.json')) {
            return { data: { struct: { enums: { KEY: { INFO: 0 } }, structs: { Info: [{ name: 'key' }] } } } };
          }
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);
  const errors: unknown[] = [];
  device.on('error', () => {});
  device.on('*', payload => {
    if (payload.event === 'error') errors.push(payload.error);
  });
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    device.connect();
    FakeWebSocket.instances[0].emit('open', {});
    await delay(5);
  } finally {
    console.warn = originalWarn;
  }

  assert.equal(FakeWebSocket.instances[0].sent.length, 0);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0]), /Device protocol struct Info is invalid/);
});

test('loads the device dashboard into tile list and tags events with ip and name', async () => {
  const definition = {
    enums: { KEY: { INFO: 0 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
        { name: 'firmware', type: 'uint8_t', dimensions: [3] },
      ],
    },
  };
  const dashboard = [
    {
      id: 'device.output.1',
      name: 'output.1',
      type: 'button',
      icon: 'bulb',
      args: ['device.output', 'device'],
      get: '(a & 1 ? 0 : 1)',
      set: '({...b, output: v, command: 2 })',
    },
  ];
  const device = new Device(
    { ip: '192.0.2.30', name: 'lamp', reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.includes('/fs?file=/tmp/dashboard.json')) throw new Error('not found');
          if (url.endsWith('/default.json')) return { data: { struct: definition, dashboard, menu: [] } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);
  const events: IDeviceEventPayload[] = [];
  device.on('*', payload => events.push(payload));

  device.connect();
  FakeWebSocket.instances[0].emit('open', {});
  await delay(10);

  assert.equal(device.list.length, 1);
  assert.equal((device.list[0] as { id: string }).id, 'device.output.1');

  const init = events.find(payload => payload.event === 'init');
  assert.equal(init?.ip, '192.0.2.30');
  assert.equal(init?.name, 'lamp');
});

test('loads a v2 default dashboard fallback with tiles', async () => {
  const definition = {
    enums: { KEY: { INFO: 0 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
    },
  };
  const device = new Device(
    { ip: '192.0.2.33', kind: 'android', port: 8080, reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.includes('/fs?file=/tmp/dashboard.json')) throw new Error('not found');
          if (url.endsWith('/default.json')) {
            return {
              data: {
                struct: definition,
                schemaVersion: 2,
                activeTab: 'main',
                tabs: [{ id: 'main', name: 'Main' }],
                tiles: [
                  { id: 'device.output.1', tab: 'main', name: 'output.1', type: 'button', args: ['device.output'] },
                ],
              },
            };
          }
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);

  device.connect();
  FakeWebSocket.instances[0].emit('open', {});
  await delay(10);

  assert.equal(device.list.length, 1);
  assert.equal((device.list[0] as { id: string }).id, 'device.output.1');
});

test('periodically refreshes the dashboard list and emits list only on changes', async () => {
  const definition = {
    enums: { KEY: { INFO: 0 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
    },
  };
  const firstDashboard = [{ id: 'device.first', name: 'first', type: 'info', args: ['device.output'] }];
  const secondDashboard = [{ id: 'device.second', name: 'second', type: 'info', args: ['device.output'] }];
  let dashboard = firstDashboard;
  let fetchCalls = 0;
  const device = new Device(
    { ip: '192.0.2.31', reconnectDelay: 1000, maxReconnectDelay: 2000, listRefreshTime: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          fetchCalls += 1;
          if (url.includes('/fs?file=/tmp/dashboard.json')) return { data: dashboard };
          if (url.endsWith('/default.json')) return { data: { struct: definition, dashboard: firstDashboard, menu: [] } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);
  const listEvents: IDeviceEventPayload[] = [];
  device.on('list', payload => listEvents.push(payload));

  const waitFor = async (condition: () => boolean, timeout = 2000) => {
    const started = Date.now();
    while (!condition()) {
      if (Date.now() - started > timeout) throw new Error('Timed out waiting for condition');
      await delay(5);
    }
  };

  device.connect();
  FakeWebSocket.instances[0].emit('open', {});
  await waitFor(() => device.list.length === 1);
  assert.equal((device.list[0] as { id: string }).id, 'device.first');
  assert.equal(listEvents.length, 0);

  // Первое периодическое обновление без изменений: запрос идёт, событие не эмитится.
  const beforeFirstRefresh = fetchCalls;
  await waitFor(() => fetchCalls > beforeFirstRefresh);
  await delay(10);
  assert.equal(listEvents.length, 0);
  assert.equal((device.list[0] as { id: string }).id, 'device.first');

  // Изменение dashboard-файла эмитит событие list.
  dashboard = secondDashboard;
  await waitFor(() => listEvents.length === 1);
  assert.equal((device.list[0] as { id: string }).id, 'device.second');

  // После disconnect таймер обновления больше не срабатывает.
  assert.equal(device.disconnect(), true);
  const afterDisconnect = fetchCalls;
  await delay(80);
  assert.equal(fetchCalls, afterDisconnect);
  assert.equal(listEvents.length, 1);
});

test('reconnect during a pending list load ignores the stale response and loads the new list', async () => {
  const definition = {
    enums: { KEY: { INFO: 0 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
    },
  };
  const staleDashboard = [{ id: 'device.stale', name: 'stale', type: 'info', args: ['device.output'] }];
  const freshDashboard = [{ id: 'device.fresh', name: 'fresh', type: 'info', args: ['device.output'] }];
  const nextDashboard = [{ id: 'device.next', name: 'next', type: 'info', args: ['device.output'] }];
  let resolveStale!: (value: { data: unknown }) => void;
  const staleResponse = new Promise<{ data: unknown }>(resolve => {
    resolveStale = resolve;
  });
  let dashboard = freshDashboard;
  let fsCalls = 0;
  let startedStale = false;
  const device = new Device(
    { ip: '192.0.2.32', reconnectDelay: 10, maxReconnectDelay: 20, listRefreshTime: 15 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.includes('/fs?file=/tmp/dashboard.json')) {
            fsCalls += 1;
            if (fsCalls === 1) {
              startedStale = true;
              return staleResponse;
            }
            return { data: dashboard };
          }
          if (url.endsWith('/default.json')) return { data: { struct: definition, dashboard: staleDashboard, menu: [] } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);
  const listEvents: IDeviceEventPayload[] = [];
  device.on('list', payload => listEvents.push(payload));

  const waitFor = async (condition: () => boolean, timeout = 2000) => {
    const started = Date.now();
    while (!condition()) {
      if (Date.now() - started > timeout) throw new Error('Timed out waiting for condition');
      await delay(5);
    }
  };

  device.connect();
  FakeWebSocket.instances[0].emit('open', {});
  await waitFor(() => startedStale);

  FakeWebSocket.instances[0].emit('close', 1006, Buffer.alloc(0));
  await waitFor(() => FakeWebSocket.instances.length === 2);
  FakeWebSocket.instances[1].emit('open', {});
  await waitFor(() => device.list.length === 1);
  assert.equal((device.list[0] as { id: string }).id, 'device.fresh');

  resolveStale({ data: staleDashboard });
  await delay(20);
  assert.equal((device.list[0] as { id: string }).id, 'device.fresh');
  assert.equal(listEvents.length, 0);

  // The fresh socket finished its initial load, so periodic refresh is active.
  dashboard = nextDashboard;
  await waitFor(() => listEvents.length === 1);
  assert.equal((device.list[0] as { id: string }).id, 'device.next');
});

test('connects to the configured HTTP port and brackets IPv6 hosts', async () => {
  const definition = {
    enums: { KEY: { INFO: 0 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
    },
  };
  const urls: string[] = [];
  const fetchClient = {
    get: async ({ url }: { url: string }) => {
      urls.push(url);
      if (url.endsWith('/default.json')) return { data: { struct: definition } };
      return { data: [] };
    },
  };

  const android = new Device(
    { ip: '192.0.2.50', kind: 'android', port: 8080, reconnectDelay: 10, maxReconnectDelay: 20 },
    { WebSocketClass: FakeWebSocket, fetchClient },
  );
  const ipv6 = new Device(
    { ip: 'fe80::1', port: 8081, reconnectDelay: 10, maxReconnectDelay: 20 },
    { WebSocketClass: FakeWebSocket, fetchClient },
  );
  devices.push(android, ipv6);

  assert.equal(android.kind, 'android');
  assert.equal(android.port, 8080);

  android.connect();
  assert.equal(FakeWebSocket.instances[0].address, 'ws://192.0.2.50:8080/esp');
  FakeWebSocket.instances[0].emit('open', {});
  await delay(5);
  assert.ok(urls.includes('http://192.0.2.50:8080/default.json'));
  assert.ok(urls.includes('http://192.0.2.50:8080/fs?file=/tmp/dashboard.json'));

  ipv6.connect();
  assert.equal(FakeWebSocket.instances[1].address, 'ws://[fe80::1]:8081/esp');
  FakeWebSocket.instances[1].emit('open', {});
  await delay(5);
  assert.ok(urls.includes('http://[fe80::1]:8081/default.json'));
  assert.ok(urls.includes('http://[fe80::1]:8081/fs?file=/tmp/dashboard.json'));
});

test('uses port 80 and the esp kind by default', () => {
  const device = new Device({ ip: '192.0.2.51' }, { WebSocketClass: FakeWebSocket });
  devices.push(device);

  assert.equal(device.kind, 'esp');
  assert.equal(device.port, 80);
  device.connect();
  assert.equal(FakeWebSocket.instances[0].address, 'ws://192.0.2.51:80/esp');
});

test('device identity keeps the registry uuid separate from the numeric device id', () => {
  const device = new Device(
    { ip: '192.0.2.13', uuid: 'uuid-13', reconnectDelay: 10, maxReconnectDelay: 20 },
    { WebSocketClass: FakeWebSocket },
  );
  devices.push(device);

  assert.equal(device.uuid, 'uuid-13');
  assert.equal(device.getInfo().uuid, 'uuid-13');
  assert.equal(device.id, -1);
  assert.equal(device.getStatus().uuid, 'uuid-13');
});

test('uses the registry id before INFO and opens without waiting for device files', async () => {
  const device = new Device(
    { ip: '192.0.2.44', deviceId: 777, reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      // A device that never answers /default.json must still be reachable.
      fetchClient: { get: () => new Promise(() => undefined) },
    },
  );
  devices.push(device);
  const events: string[] = [];
  device.on('*', payload => events.push(payload.event));

  assert.equal(device.id, 777);
  device.connect();
  FakeWebSocket.instances[0].emit('open', {});
  await delay(5);

  assert.ok(events.includes('open'));
  assert.equal(device.id, 777);
});

test('resolves the endpoint before connecting and reports address updates', async () => {
  const updates: Array<{ ip: string; port: number }> = [];
  const device = new Device(
    {
      kind: 'android',
      recordId: 5,
      resolveEndpoint: async () => ({ ip: '192.0.2.60', port: 8080 }),
      onEndpointResolved: endpoint => updates.push(endpoint),
      reconnectDelay: 10,
      maxReconnectDelay: 20,
    },
    { WebSocketClass: FakeWebSocket },
  );
  devices.push(device);

  assert.equal(device.ip, '');
  assert.equal(device.recordId, 5);
  assert.equal(await device.connect(), true);
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(FakeWebSocket.instances[0].address, 'ws://192.0.2.60:8080/esp');
  assert.equal(device.ip, '192.0.2.60');
  assert.equal(device.port, 8080);
  assert.equal(device.getStatus().ip, '192.0.2.60');
  assert.equal(device.getInfo().ip, '192.0.2.60');
  assert.deepEqual(updates, [{ ip: '192.0.2.60', port: 8080 }]);

  assert.equal(await device.connect(), true);
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(updates.length, 1);
});

test('schedules reconnect when discovery cannot resolve the endpoint', async () => {
  const endpoints: Array<{ ip: string; port: number } | null> = [null, { ip: '192.0.2.61', port: 80 }];
  let calls = 0;
  const device = new Device(
    {
      resolveEndpoint: async () => endpoints[Math.min(calls++, endpoints.length - 1)] ?? null,
      reconnectDelay: 10,
      maxReconnectDelay: 20,
    },
    { WebSocketClass: FakeWebSocket },
  );
  devices.push(device);

  assert.equal(await device.connect(), false);
  assert.equal(FakeWebSocket.instances.length, 0);

  await delay(20);
  assert.equal(calls, 2);
  assert.equal(FakeWebSocket.instances.length, 1);
  assert.equal(FakeWebSocket.instances[0].address, 'ws://192.0.2.61:80/esp');
});

test('resolves a new address on reconnect and reports the endpoint change', async () => {
  const endpoints = [
    { ip: '192.0.2.62', port: 80 },
    { ip: '192.0.2.63', port: 8080 },
  ];
  let calls = 0;
  const updates: Array<{ ip: string; port: number }> = [];
  const device = new Device(
    {
      resolveEndpoint: async () => endpoints[Math.min(calls++, endpoints.length - 1)] ?? null,
      onEndpointResolved: endpoint => updates.push(endpoint),
      reconnectDelay: 10,
      maxReconnectDelay: 20,
    },
    { WebSocketClass: FakeWebSocket },
  );
  devices.push(device);

  await device.connect();
  assert.equal(FakeWebSocket.instances[0].address, 'ws://192.0.2.62:80/esp');
  FakeWebSocket.instances[0].emit('close', 1006, Buffer.alloc(0));

  await delay(20);
  assert.equal(FakeWebSocket.instances.length, 2);
  assert.equal(FakeWebSocket.instances[1].address, 'ws://192.0.2.63:8080/esp');
  assert.equal(device.ip, '192.0.2.63');
  assert.equal(device.port, 8080);
  assert.deepEqual(updates, [
    { ip: '192.0.2.62', port: 80 },
    { ip: '192.0.2.63', port: 8080 },
  ]);
});

test('coalesces repeated connect during resolution and cancels it on disconnect', async () => {
  let release!: (value: { ip: string; port: number } | null) => void;
  let calls = 0;
  const device = new Device(
    {
      resolveEndpoint: () => {
        calls += 1;
        return new Promise(resolve => {
          release = resolve;
        });
      },
      reconnectDelay: 10,
      maxReconnectDelay: 20,
    },
    { WebSocketClass: FakeWebSocket },
  );
  devices.push(device);

  const first = device.connect();
  const second = device.connect();
  assert.equal(calls, 1);
  assert.equal(first, second);
  assert.equal(device.disconnect(), true);
  release({ ip: '192.0.2.64', port: 80 });
  assert.equal(await first, false);

  await delay(20);
  assert.equal(FakeWebSocket.instances.length, 0);
});

test('periodically polls INFO while connected and stops after disconnect', async () => {
  const definition = {
    enums: { KEY: { INFO: 0, CUSTOM: 1 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
      Custom: [
        { name: 'key', type: 'uint8_t' },
        { name: 'value', type: 'uint16_t' },
      ],
    },
  };
  const device = new Device(
    { ip: '192.0.2.70', reconnectDelay: 1000, maxReconnectDelay: 2000, infoRefreshTime: 10 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.endsWith('/default.json')) return { data: { struct: definition, dashboard: [], menu: [] } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);

  device.connect();
  const socket = FakeWebSocket.instances[0];
  socket.emit('open', {});
  await delay(5);
  assert.equal(socket.sent.length, 1);

  await delay(25);
  assert.ok(socket.sent.length >= 2, `expected periodic INFO, got ${socket.sent.length} frames`);
  const frame = new Uint8Array(socket.sent[socket.sent.length - 1] as ArrayBuffer);
  assert.deepEqual([...frame], [0]);

  assert.equal(device.disconnect(), true);
  const sentAfterDisconnect = socket.sent.length;
  await delay(30);
  assert.equal(socket.sent.length, sentAfterDisconnect);
});

test('routes text and tagged voice audio frames without decoding them as protocol frames', async () => {
  const definition = {
    enums: { KEY: { INFO: 0, CUSTOM: 1 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
      Custom: [
        { name: 'key', type: 'uint8_t' },
        { name: 'value', type: 'uint16_t' },
      ],
    },
  };
  const device = new Device(
    { ip: '192.0.2.80', reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.endsWith('/default.json')) return { data: { struct: definition, dashboard: [], menu: [] } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);
  const events: IDeviceEventPayload[] = [];
  device.on('*', payload => events.push(payload));

  device.connect();
  const socket = FakeWebSocket.instances[0];
  socket.emit('open', {});
  await delay(5);

  const text = JSON.stringify({ type: 'hello', protocol: 2 });
  socket.emit('message', Buffer.from(text), false);
  const voiceText = events.find(payload => payload.event === 'voice-text') as
    | (IDeviceEventPayload & { text?: string })
    | undefined;
  assert.equal(voiceText?.text, text);

  socket.emit('message', Buffer.from([0xff, 0x01, 1, 2, 3, 4]), true);
  const voiceAudio = events.find(payload => payload.event === 'voice-audio') as
    | (IDeviceEventPayload & { audio?: Buffer })
    | undefined;
  assert.ok(Buffer.isBuffer(voiceAudio?.audio));
  assert.deepEqual([...voiceAudio!.audio!], [1, 2, 3, 4]);

  // 0xFF-prefixed frames must never reach the protocol decoder.
  assert.equal(events.filter(payload => payload.event === 'message').length, 0);

  const encoder = new VuespStruct();
  encoder.init(definition);
  const stateFrame = encoder.set('CUSTOM', { value: 42 });
  assert.ok(stateFrame);
  socket.emit('message', stateFrame, true);
  const message = events.find(payload => payload.event === 'message');
  assert.equal(message?.key, 'CUSTOM');
  assert.deepEqual(message?.data, { key: 1, value: 42 });
});

test('sendText and sendBinary write frames only while connected and open', async () => {
  const definition = {
    enums: { KEY: { INFO: 0 } },
    structs: {
      Info: [
        { name: 'key', type: 'uint8_t' },
        { name: 'id', type: 'uint32_t' },
      ],
    },
  };
  const device = new Device(
    { ip: '192.0.2.81', reconnectDelay: 10, maxReconnectDelay: 20 },
    {
      WebSocketClass: FakeWebSocket,
      fetchClient: {
        get: async ({ url }) => {
          if (url.endsWith('/default.json')) return { data: { struct: definition } };
          return { data: [] };
        },
      },
    },
  );
  devices.push(device);

  assert.equal(device.sendText('early'), false);
  assert.equal(device.sendBinary(Buffer.from([0xff, 0x01])), false);

  device.connect();
  const socket = FakeWebSocket.instances[0];
  socket.emit('open', {});
  await delay(5);

  socket.readyState = FakeWebSocket.CLOSING;
  assert.equal(device.sendText('closed'), false);
  socket.readyState = FakeWebSocket.OPEN;

  assert.equal(device.sendText('{"type":"voice_open"}'), true);
  assert.equal(socket.sent.at(-1), '{"type":"voice_open"}');

  const audio = Buffer.from([0xff, 0x01, 5, 6]);
  assert.equal(device.sendBinary(audio), true);
  assert.equal(socket.sent.at(-1), audio);
  assert.equal(socket.sentOptions.at(-1)?.binary, true);

  device.disconnect();
  assert.equal(device.sendText('after'), false);
  assert.equal(device.sendBinary(audio), false);
});
