import assert from 'node:assert/strict';
import { test } from 'node:test';

import { HubEngine, type IEngineStatus, type IHubLifecycle } from '@root/src/engine.ts';

const createLogger = () => {
  const info: unknown[][] = [];
  const error: unknown[][] = [];
  return {
    info,
    error,
    logger: {
      info: (...args: unknown[]) => info.push(args),
      error: (...args: unknown[]) => error.push(args),
    },
  };
};

const createFakeHub = (hooks: { onStart?: () => Promise<void>; onStop?: () => Promise<void> } = {}) => ({
  startCalls: 0,
  stopCalls: 0,
  async start() {
    this.startCalls += 1;
    await hooks.onStart?.();
  },
  async stop() {
    this.stopCalls += 1;
    await hooks.onStop?.();
  },
});

test('starts, stops and starts a fresh hub instance with status transitions', async () => {
  const hubs: Array<ReturnType<typeof createFakeHub>> = [];
  const { logger } = createLogger();
  const engine = new HubEngine({
    createHub: () => {
      const hub = createFakeHub();
      hubs.push(hub);
      return hub;
    },
    host: '127.0.0.1',
    port: 3005,
    logger,
    now: () => 123,
  });

  const statuses: IEngineStatus[] = [];
  const unsubscribe = engine.subscribe(status => statuses.push(status));

  assert.equal(engine.getStatus().state, 'stopped');
  await engine.start();
  const running = engine.getStatus();
  assert.equal(running.state, 'running');
  assert.equal(running.host, '127.0.0.1');
  assert.equal(running.port, 3005);
  assert.equal(running.url, 'http://127.0.0.1:3005');
  assert.equal(running.startedAt, 123);
  assert.equal(running.lastError, null);
  assert.equal(hubs.length, 1);
  assert.equal(hubs[0]?.startCalls, 1);

  await engine.stop();
  assert.equal(engine.getStatus().state, 'stopped');
  assert.equal(engine.getStatus().startedAt, null);
  assert.equal(hubs[0]?.stopCalls, 1);

  await engine.start();
  assert.equal(hubs.length, 2);
  assert.equal(hubs[1]?.startCalls, 1);
  assert.equal(engine.getStatus().state, 'running');
  assert.deepEqual(
    statuses.map(status => status.state),
    ['starting', 'running', 'stopping', 'stopped', 'starting', 'running'],
  );

  unsubscribe();
  await engine.stop();
});

test('captures startup failures and recovers on the next start', async () => {
  const { logger, error } = createLogger();
  let attempt = 0;
  const engine = new HubEngine({
    createHub: () => {
      attempt += 1;
      if (attempt === 1) throw new Error('web UI не собран: выполните npm run build:hub');
      return createFakeHub();
    },
    host: '127.0.0.1',
    port: 3005,
    logger,
  });

  await engine.start();
  const failed = engine.getStatus();
  assert.equal(failed.state, 'error');
  assert.equal(failed.lastError, 'web UI не собран: выполните npm run build:hub');
  assert.equal(failed.startedAt, null);
  assert.equal(error.length, 1);

  await engine.restart();
  assert.equal(engine.getStatus().state, 'running');
  assert.equal(engine.getStatus().lastError, null);
  await engine.stop();
});

test('cleans up a hub whose start failed and keeps the startup error', async () => {
  const { logger } = createLogger();
  let stopCalls = 0;
  const engine = new HubEngine({
    createHub: () => ({
      async start() {
        throw new Error('listen EADDRINUSE: address already in use 127.0.0.1:3005');
      },
      async stop() {
        stopCalls += 1;
      },
    }),
    host: '127.0.0.1',
    port: 3005,
    logger,
  });

  await engine.start();
  assert.equal(engine.getStatus().state, 'error');
  assert.equal(engine.getStatus().lastError, 'listen EADDRINUSE: address already in use 127.0.0.1:3005');
  assert.equal(stopCalls, 1);
});

test('captures shutdown errors and stop timeouts', async () => {
  const { logger } = createLogger();
  const failing = new HubEngine({
    createHub: () => createFakeHub({
      onStop: async () => {
        throw new Error('stop exploded');
      },
    }),
    host: '127.0.0.1',
    port: 3005,
    stopTimeoutMs: 1_000,
    logger,
  });
  await failing.start();
  await failing.stop();
  assert.equal(failing.getStatus().state, 'error');
  assert.equal(failing.getStatus().lastError, 'stop exploded');

  const hanging = new HubEngine({
    createHub: () => createFakeHub({
      onStop: () => new Promise<void>(() => undefined),
    }),
    host: '127.0.0.1',
    port: 3005,
    stopTimeoutMs: 20,
    logger,
  });
  await hanging.start();
  await hanging.stop();
  assert.equal(hanging.getStatus().state, 'error');
  assert.equal(hanging.getStatus().lastError, 'IHub shutdown timed out');
});

test('serializes concurrent start and restart requests', async () => {
  let releaseStart: (() => void) | undefined;
  const startGate = new Promise<void>(resolve => {
    releaseStart = resolve;
  });
  const hubs: Array<ReturnType<typeof createFakeHub>> = [];
  const { logger } = createLogger();
  const engine = new HubEngine({
    createHub: () => {
      const index = hubs.length;
      const hub = createFakeHub({
        onStart: index === 0 ? () => startGate : undefined,
      });
      hubs.push(hub);
      return hub;
    },
    host: '127.0.0.1',
    port: 3005,
    logger,
  });

  const first = engine.start();
  const duplicate = engine.start();
  const restart = engine.restart();

  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(hubs.length, 1);
  assert.equal(engine.getStatus().state, 'starting');

  releaseStart?.();
  await Promise.all([first, duplicate, restart]);

  assert.equal(hubs.length, 2);
  assert.equal(hubs[0]?.startCalls, 1);
  assert.equal(hubs[0]?.stopCalls, 1);
  assert.equal(hubs[1]?.startCalls, 1);
  assert.equal(engine.getStatus().state, 'running');
  await engine.stop();
});

test('second instance refresh is a no-op for the lifecycle and formats IPv6 URLs', async () => {
  const { logger } = createLogger();
  const hub: IHubLifecycle = createFakeHub();
  const engine = new HubEngine({
    createHub: () => hub,
    host: '::1',
    port: 3005,
    logger,
  });

  assert.equal(engine.getStatus().url, 'http://[::1]:3005');
  await engine.start();
  await engine.start();
  await engine.stop();
  await engine.stop();
  assert.equal((hub as ReturnType<typeof createFakeHub>).startCalls, 1);
  assert.equal((hub as ReturnType<typeof createFakeHub>).stopCalls, 1);
  assert.equal(engine.getStatus().state, 'stopped');
});
