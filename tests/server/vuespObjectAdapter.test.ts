import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { attachVuespObjects } from '@server/modules/devices/application/vuespObjectAdapter.ts';

const defaultList = () => [{
  id: 42,
  uuid: 'uuid-42',
  ip: '192.0.2.42',
  name: 'Lamp',
  list: [] as unknown[],
  enums: {},
}];

const createRuntime = (initialList: ReturnType<typeof defaultList> = defaultList()) => {
  let list = initialList;
  const handlers = new Map<string, Set<(payload: unknown) => void>>();
  const emit = (event: string, payload: unknown) => {
    for (const listener of handlers.get(event) ?? []) listener(payload);
  };
  return {
    getList: () => list,
    setList(next: ReturnType<typeof defaultList>) {
      list = next;
    },
    getState: () => ({ device: { a: 1, b: 2 } }),
    on(event: string, listener: (payload: unknown) => void) {
      const set = handlers.get(event) ?? new Set();
      set.add(listener);
      handlers.set(event, set);
      return this;
    },
    off(event: string, listener: (payload: unknown) => void) {
      handlers.get(event)?.delete(listener);
    },
    emit(payload: unknown) {
      emit('data', payload);
    },
    emitStatus(running: unknown) {
      emit('status', running);
    },
  };
};

test('ping registers a device and tracks liveness before INFO arrives', async () => {
  const runtime = createRuntime();
  const registry = new ObjectRegistry();
  const adapter = attachVuespObjects(runtime as never, registry);

  try {
    runtime.emit({ event: 'ping', id: -1, uuid: 'uuid-42', ip: '192.0.2.42', key: 'PING', data: { delta: 120 } });
    const online = registry.getDevice('uuid-42');
    assert.equal(online?.online, true);
    assert.equal(online?.legacyId, 42);
    assert.equal(online?.source, 'vuesp');

    // Between the thresholds the previous state is kept (no flapping).
    runtime.emit({ event: 'ping', id: -1, uuid: 'uuid-42', ip: '192.0.2.42', key: 'PING', data: { delta: 10_000 } });
    assert.equal(registry.getDevice('uuid-42')?.online, true);

    runtime.emit({ event: 'ping', id: -1, uuid: 'uuid-42', ip: '192.0.2.42', key: 'PING', data: { delta: 20_000 } });
    assert.equal(registry.getDevice('uuid-42')?.online, false);

    runtime.emit({ event: 'message', id: 42, uuid: 'uuid-42', ip: '192.0.2.42', key: 'DEVICE', data: { output: 1 } });
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.equal(registry.getDevice('uuid-42')?.online, true);
  } finally {
    adapter.detach();
  }
});

test('list event resynchronizes the dashboard and removes missing entities', () => {
  const tileA = { id: 'device.a', name: 'A', type: 'info', args: ['device.a'], get: 'a' };
  const tileB = { id: 'device.b', name: 'B', type: 'info', args: ['device.b'], get: 'b' };
  const runtime = createRuntime([{
    id: 42,
    uuid: 'uuid-42',
    ip: '192.0.2.42',
    name: 'Lamp',
    list: [tileA, tileB],
    enums: {},
  }]);
  const registry = new ObjectRegistry();
  const adapter = attachVuespObjects(runtime as never, registry);

  try {
    runtime.emit({ event: 'list', id: 42, uuid: 'uuid-42', ip: '192.0.2.42' });
    assert.deepEqual(registry.listEntities('uuid-42').map(entity => entity.key).sort(), ['device.a', 'device.b']);

    runtime.setList([{
      id: 42,
      uuid: 'uuid-42',
      ip: '192.0.2.42',
      name: 'Lamp',
      list: [tileA],
      enums: {},
    }]);
    runtime.emit({ event: 'list', id: 42, uuid: 'uuid-42', ip: '192.0.2.42' });

    assert.deepEqual(registry.listEntities('uuid-42').map(entity => entity.key), ['device.a']);
    assert.equal(registry.getEntity('uuid-42', 'device.b'), null);
  } finally {
    adapter.detach();
  }
});

test('status=true removes only owned devices absent from the runtime list', () => {
  const runtime = createRuntime([{
    id: 42,
    uuid: 'uuid-42',
    ip: '192.0.2.42',
    name: 'Lamp',
    list: [],
    enums: {},
  }, {
    id: 43,
    uuid: 'uuid-43',
    ip: '192.0.2.43',
    name: 'Removed',
    list: [],
    enums: {},
  }]);
  const registry = new ObjectRegistry();
  const adapter = attachVuespObjects(runtime as never, registry);

  runtime.emit({ event: 'list', id: 42, uuid: 'uuid-42', ip: '192.0.2.42' });
  runtime.emit({ event: 'list', id: 43, uuid: 'uuid-43', ip: '192.0.2.43' });
  // Devices of other adapters must survive vuesp runtime reconciliation.
  registry.upsertDevice({ deviceId: '1001', name: 'Phone', ip: '192.0.2.50', online: true });

  runtime.setList([{
    id: 42,
    uuid: 'uuid-42',
    ip: '192.0.2.42',
    name: 'Lamp',
    list: [],
    enums: {},
  }]);
  runtime.emitStatus(false);
  assert.ok(registry.getDevice('uuid-43'));

  runtime.emitStatus(true);
  assert.ok(registry.getDevice('uuid-42'));
  assert.equal(registry.getDevice('uuid-43'), null);
  assert.ok(registry.getDevice('1001'));

  adapter.detach();
  runtime.setList([]);
  runtime.emitStatus(true);
  assert.ok(registry.getDevice('uuid-42'));
});
