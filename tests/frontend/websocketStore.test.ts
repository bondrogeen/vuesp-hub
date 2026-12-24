import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPinia, setActivePinia } from 'pinia';
import { markRaw } from 'vue';

import { useWebSocketStore } from '@/stores/WebSocketStore.ts';

type Listener = (data?: unknown) => void;
type FakeAck = (error: Error | null, response?: { status?: string; message?: string; list?: unknown[]; running?: boolean }) => void;

const createSocket = () => {
  const listeners = new Map<string, Listener>();
  const events: string[] = [];
  let running = false;
  return {
    connected: true,
    events,
    on(event: string, listener: Listener) {
      listeners.set(event, listener);
    },
    server(event: string, data?: unknown) {
      listeners.get(event)?.(data);
    },
    timeout() {
      return this;
    },
    emit(event: string, _data: unknown, callback: FakeAck) {
      events.push(event);
      if (event === 'service:get-status') callback(null, { running });
      if (event === 'service:start') {
        running = true;
        callback(null, { status: 'success' });
      }
      if (event === 'service:stop') {
        running = false;
        callback(null, { status: 'success' });
      }
      if (event === 'device:list') callback(null, { status: 'success', list: [] });
    },
    connect() {
      return listeners.get('connect')?.();
    },
    disconnect() {},
  };
};

test('initializes the device service and reuses it when the socket reconnects', async () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();
  const socket = createSocket();
  store.socket = markRaw(socket) as never;
  assert.equal(store.connect(), socket);

  await store.initializeConnection();
  assert.equal(socket.events.filter(event => event === 'service:start').length, 1);
  assert.equal(socket.events.includes('device:menus'), false);
  assert.equal(store.serviceRunning, true);
  assert.deepEqual(store.list, []);

  await store.initializeConnection();
  assert.equal(socket.events.filter(event => event === 'service:start').length, 1);
  assert.equal(store.connectionError, '');
});

test('tracks service status from server events and start/stop acknowledgements', async () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();
  const socket = createSocket();
  store.bindSocket(markRaw(socket) as never);

  socket.server('service:status', { running: true });
  assert.equal(store.serviceRunning, true);

  socket.server('service:status', { running: false });
  assert.equal(store.serviceRunning, false);

  socket.server('service:status', { running: 'yes' });
  assert.equal(store.serviceRunning, false);

  await store.initializeConnection();
  assert.equal(store.serviceRunning, true);

  await store.stopService();
  assert.equal(store.serviceRunning, false);

  await store.startService();
  assert.equal(store.serviceRunning, true);
});

test('aggregates per-device dashboard state keyed by device ip', () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();

  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'INFO', data: { id: 42, name: 'lamp' } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'DEVICE', data: { output: 1, command: 0 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'PORT', data: { gpio: 25, value: 1 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'PORT', data: { gpio: 26, value: 0 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'DALLAS', data: { address: [40, 1, 2], value: 21.5 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'PING', data: { delta: 120 } });

  const main = store.mains['192.168.1.10'];
  assert.deepEqual(main.info, { id: 42, name: 'lamp' });
  assert.deepEqual(main.device, { output: 1, command: 0 });
  assert.deepEqual(main.ports['25'], { gpio: 25, value: 1 });
  assert.deepEqual(main.ports['26'], { gpio: 26, value: 0 });
  assert.deepEqual(main.dallas['280102'], { address: [40, 1, 2], value: 21.5 });
  assert.deepEqual(main.ping, { delta: 120 });

  // Real liveness pings arrive as `event: 'ping'` and must update both the
  // dashboard state and the raw per-device state.
  store.onData({ event: 'ping', id: -1, uuid: 'uuid-42', ip: '192.168.1.11', key: 'PING', data: { delta: 300 } });
  assert.deepEqual(store.mains['192.168.1.11'].ping, { delta: 300 });
  assert.deepEqual(store.devices['uuid-42'].PING, { delta: 300 });

  // Raw transport state is keyed by a stable identity (ip when uuid is absent).
  assert.deepEqual(store.devices['192.168.1.10'].INFO, { id: 42, name: 'lamp' });
});

test('accumulates normalized device snapshots keyed by hex device id', () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();

  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'INFO', data: { id: 42, name: 'lamp' } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'DEVICE', data: { output: 1, command: 0 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'PORT', data: { gpio: 4, value: 1 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'DALLAS', data: { address: [40, 1, 2], value: 21.5 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'MESSAGE', data: { index: 2, text: 'hello' } });

  assert.deepEqual(store.deviceSnapshots['0000002A'], {
    info: { id: 42, name: 'lamp' },
    device: { output: 1, command: 0 },
    ports: { 4: { gpio: 4, value: 1 } },
    dallas: { 280102: { address: [40, 1, 2], value: 21.5 } },
    slots: { 2: { index: 2, text: 'hello' } },
  });

  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'PORT', data: { gpio: 4, value: 0 } });
  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'INFO', data: { id: 42, name: 'lamp-2' } });

  assert.deepEqual(store.deviceSnapshots['0000002A'], {
    info: { id: 42, name: 'lamp-2' },
    device: { output: 1, command: 0 },
    ports: { 4: { gpio: 4, value: 0 } },
    dallas: { 280102: { address: [40, 1, 2], value: 21.5 } },
    slots: { 2: { index: 2, text: 'hello' } },
  });
});

test('falls back to numeric legacyId and ignores non-numeric ids for snapshots', () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();

  store.onData({ event: 'message', id: 'device-uuid', legacyId: 43, key: 'INFO', data: { id: 43, name: 'relay' } });
  store.onData({ event: 'message', id: '42', key: 'INFO', data: { id: 42, name: 'ignored' } });
  store.onData({ event: 'message', id: 'invalid', key: 'INFO', data: { name: 'invalid' } });

  assert.deepEqual(store.deviceSnapshots, {
    '0000002B': { info: { id: 43, name: 'relay' } },
  });
});

test('keeps device snapshots across close events and service stop and ignores ping', () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();
  const socket = createSocket();
  store.bindSocket(markRaw(socket) as never);

  store.onData({ event: 'message', id: 42, ip: '192.168.1.10', key: 'INFO', data: { id: 42, name: 'lamp' } });
  store.onData({ event: 'ping', id: 42, ip: '192.168.1.10', key: 'PING', data: { delta: 120 } });
  store.onData({ event: 'close', id: 42, ip: '192.168.1.10', key: 'INFO' });

  assert.deepEqual(store.deviceSnapshots, {
    '0000002A': { info: { id: 42, name: 'lamp' } },
  });

  socket.server('service:status', { running: false });
  assert.equal(store.serviceRunning, false);
  assert.deepEqual(store.mains, {});
  assert.deepEqual(store.deviceSnapshots, {
    '0000002A': { info: { id: 42, name: 'lamp' } },
  });
});

test('deletes snapshot paths safely and supports leading devices key and arrays', () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();

  store.onData({ event: 'message', id: 42, key: 'INFO', data: { id: 42, name: 'lamp', firmware: [1, 2] } });
  store.onData({ event: 'message', id: 42, key: 'PORT', data: { gpio: 4, value: 1 } });
  store.onData({ event: 'message', id: 43, key: 'INFO', data: { id: 43, name: 'relay' } });

  store.deleteSnapshotPath(['0000002A', 'info', 'name']);
  assert.deepEqual(store.deviceSnapshots['0000002A'].info, { id: 42, firmware: [1, 2] });

  store.deleteSnapshotPath(['devices', '0000002A', 'info', 'id']);
  assert.deepEqual(store.deviceSnapshots['0000002A'].info, { firmware: [1, 2] });

  store.deleteSnapshotPath(['0000002A', 'info', 'firmware', '0']);
  assert.deepEqual(store.deviceSnapshots['0000002A'].info, { firmware: [2] });

  store.deleteSnapshotPath(['0000002A', 'ports', '4']);
  assert.deepEqual(store.deviceSnapshots['0000002A'].ports, {});

  const before = JSON.parse(JSON.stringify(store.deviceSnapshots));
  store.deleteSnapshotPath(['0000002A', 'info', 'missing']);
  store.deleteSnapshotPath(['FFFFFFFF', 'info']);
  store.deleteSnapshotPath([]);
  assert.deepEqual(store.deviceSnapshots, before);

  store.deleteSnapshotPath(['0000002B']);
  assert.deepEqual(Object.keys(store.deviceSnapshots), ['0000002A']);

  store.deleteSnapshotPath(['devices']);
  assert.deepEqual(store.deviceSnapshots, {});
});

test('stores Android state under state and removes legacy ports and device sections', () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();

  store.onData({ event: 'message', id: 77, key: 'PORT', data: { gpio: 4, value: 1 } });
  store.onData({ event: 'message', id: 77, key: 'DEVICE', data: { analog: 1, now: 2 } });

  assert.deepEqual(store.deviceSnapshots['0000004D'].ports, { 4: { gpio: 4, value: 1 } });
  assert.deepEqual(store.deviceSnapshots['0000004D'].device, { analog: 1, now: 2 });

  store.onData({
    event: 'message',
    id: 77,
    key: 'ANDROIDSTATE',
    data: { batteryLevel: 80, ip: [192, 168, 1, 10], key: 12, extra: 'kept' },
  });

  assert.equal('androidstate' in store.deviceSnapshots['0000004D'], false);
  assert.equal('ports' in store.deviceSnapshots['0000004D'], false);
  assert.equal('device' in store.deviceSnapshots['0000004D'], false);
  assert.deepEqual(store.deviceSnapshots['0000004D'].state, {
    battery: { level: 80 },
    screen: {},
    volume: {},
    network: { ip: '192.168.1.10' },
    cpu: {},
    ram: {},
    storage: {},
    system: {},
    extra: 'kept',
  });

  store.onData({ event: 'message', id: 77, key: 'PORT', data: { gpio: 5, value: 1 } });
  store.onData({ event: 'message', id: 77, key: 'DEVICE', data: { analog: 3 } });
  store.onData({ event: 'message', id: 77, key: 'INFO', data: { id: 77, name: 'phone' } });

  assert.equal('ports' in store.deviceSnapshots['0000004D'], false);
  assert.equal('device' in store.deviceSnapshots['0000004D'], false);
  assert.deepEqual(store.deviceSnapshots['0000004D'].info, { id: 77, name: 'phone' });

  store.onData({
    event: 'message',
    id: 77,
    key: 'ANDROIDSTATE',
    data: { batteryLevel: 55, wifiConnected: false, key: 12 },
  });

  assert.deepEqual(store.deviceSnapshots['0000004D'].state, {
    battery: { level: 55 },
    screen: {},
    volume: {},
    network: { connected: false },
    cpu: {},
    ram: {},
    storage: {},
    system: {},
  });
});

test('keeps DEVICE and ports sections for ESP devices', () => {
  setActivePinia(createPinia());
  const store = useWebSocketStore();

  store.onData({ event: 'message', id: 78, key: 'DEVICE', data: { analog: 1, now: 2, list: 3, message: 'esp' } });
  store.onData({ event: 'message', id: 78, key: 'PORT', data: { gpio: 5, value: 1 } });

  assert.deepEqual(store.deviceSnapshots['0000004E'].device, { analog: 1, now: 2, list: 3, message: 'esp' });
  assert.deepEqual(store.deviceSnapshots['0000004E'].ports, { 5: { gpio: 5, value: 1 } });
});
