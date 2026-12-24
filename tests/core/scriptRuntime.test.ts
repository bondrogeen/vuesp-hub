import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { ActionService, type IActionTarget } from '@core/application/actionService.ts';
import { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { ScriptRuntime, type IScriptRecord } from '@core/application/scriptRuntime.ts';
import { normalizePermissions, type IScriptPermissions } from '@core/application/scriptPermissions.ts';

const runnerPath = path.resolve('server/modules/scripts/script-runner.cjs');

const setup = (options: {
  dataDirectory?: string;
  scripts?: IScriptRecord[];
  stateStore?: ConstructorParameters<typeof ScriptRuntime>[0]['stateStore'];
  historyQuery?: (query: unknown) => unknown;
} = {}) => {
  const registry = new ObjectRegistry();
  registry.upsertDevice({ deviceId: 'uuid-1', name: 'Lamp', ip: '192.0.2.1', online: true });
  registry.syncEntities('uuid-1', [{
    id: 'uuid-1/power',
    deviceId: 'uuid-1',
    key: 'power',
    name: 'Power',
    type: 'switch',
    entityType: 'switch',
    available: true,
    get: { value: false, display: 'Off', status: 'live', updatedAt: 1, lastChanged: 1 },
    set: { kind: 'native', pending: false, status: 'idle', ack: 'none', queue: false },
  }]);
  const calls: unknown[] = [];
  const target: IActionTarget = {
    async execute(request) {
      calls.push(request);
      return { commands: [{ comm: 'DEVICE', ok: true }] };
    },
  };
  const actions = new ActionService({ registry, target });
  const scripts = options.scripts ? new Map(options.scripts.map(script => [script.name, script])) : undefined;
  const runtime = new ScriptRuntime({
    registry,
    actions,
    ...(options.dataDirectory ? { dataDirectory: options.dataDirectory } : {}),
    ...(options.stateStore ? { stateStore: options.stateStore } : {}),
    ...(options.historyQuery
      ? {
          history: {
            query: async (query: unknown) => [options.historyQuery!(query)] as never,
            append: async () => undefined,
            retention: async () => 0,
            health: async () => ({ ok: true, status: 'ok' }),
            close: async () => undefined,
          },
        }
      : {}),
    ...(scripts
      ? { scripts: { getByName: async (name: string) => scripts.get(name) ?? null } }
      : {}),
    runnerPath,
  });
  return { registry, actions, runtime, calls };
};

const permissions = (value: unknown): IScriptPermissions => normalizePermissions(value);

const makeTempDir = async (): Promise<{ directory: string; cleanup: () => Promise<void> }> => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'vuesp-script-test-'));
  return {
    directory,
    cleanup: () => rm(directory, { recursive: true, force: true }),
  };
};

test('script runtime executes a script and returns output', async () => {
  const { runtime } = setup();
  const result = await runtime.run({ code: 'console.log("hello"); return 2 + 2;' });
  assert.equal(result.ok, true);
  assert.equal(result.output, 4);
  assert.equal(result.logs[0]?.message, 'hello');
});

test('script runtime supports now, sleep, args and log levels', async () => {
  const { runtime } = setup();
  const result = await runtime.run({
    code: 'log("warn", "careful"); await sleep(10); return { now: now() > 0, args };',
    args: [1, 'two', true],
    timeoutMs: 1_000,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.output, { now: true, args: [1, 'two', true] });
  assert.deepEqual(result.logs[0], { level: 'warn', message: 'careful' });
});

test('script runtime defaults args to an empty array', async () => {
  const { runtime } = setup();
  const result = await runtime.run({ code: 'return args;' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.output, []);
});

test('script runtime limits log count and message size', async () => {
  const { runtime } = setup();
  const result = await runtime.run({
    code: 'for (let i = 0; i < 130; i += 1) console.log("x".repeat(3000)); return true;',
    timeoutMs: 2_000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.logs.length, 100);
  assert.equal(result.logs[0]?.message.length, 2_000);
});

test('script runtime kills an infinite loop and stays alive', async () => {
  const { runtime } = setup();
  const result = await runtime.run({ code: 'while (true) {}', timeoutMs: 200 });
  assert.equal(result.ok, false);
  assert.equal(result.error?.kind, 'timeout');
  const next = await runtime.run({ code: 'return "alive";' });
  assert.equal(next.ok, true);
  assert.equal(next.output, 'alive');
});

test('script runtime enforces memory limits and stays alive', async () => {
  const { runtime } = setup();
  for (const code of [
    'return new Array(1e9).length;',
    'return new Array(1e9).fill(0).length;',
    'return "x".repeat(1e9).length;',
  ]) {
    const result = await runtime.run({ code, memoryMb: 8, timeoutMs: 2_000 });
    assert.equal(result.ok, false, code);
    assert.notEqual(result.error, undefined);
  }
  const next = await runtime.run({ code: 'return 1 + 1;', memoryMb: 8 });
  assert.equal(next.ok, true);
  assert.equal(next.output, 2);
});

test('script runtime does not expose Node globals or host internals', async () => {
  const { runtime } = setup();
  const result = await runtime.run({
    code: `
      let functionEscape = 'safe';
      try { Function('return process')(); functionEscape = 'leaked'; } catch { functionEscape = 'blocked'; }
      let constructorEscape = 'safe';
      try { ({}).constructor.constructor('return process')(); constructorEscape = 'leaked'; } catch { constructorEscape = 'blocked'; }
      let hostEscape = 'safe';
      try { getEntity.constructor('return process')(); hostEscape = 'leaked'; } catch { hostEscape = 'blocked'; }
      let globalEscape = 'safe';
      try { console.log.constructor('return process')(); globalEscape = 'leaked'; } catch { globalEscape = 'blocked'; }
      return {
        process: typeof process,
        require: typeof require,
        fetch: typeof fetch,
        Buffer: typeof Buffer,
        module: typeof module,
        globalProcess: typeof globalThis.process,
        globalFunction: Function('return typeof process')(),
        functionEscape,
        constructorEscape,
        hostEscape,
        globalEscape,
        hostFunctions: [typeof getEntity, typeof setEntity, typeof queryHistory, typeof devices, typeof entities, typeof state],
      };
    `,
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.output, {
    process: 'undefined',
    require: 'undefined',
    fetch: 'undefined',
    Buffer: 'undefined',
    module: 'undefined',
    globalProcess: 'undefined',
    globalFunction: 'undefined',
    functionEscape: 'blocked',
    constructorEscape: 'blocked',
    hostEscape: 'blocked',
    globalEscape: 'blocked',
    hostFunctions: ['function', 'function', 'function', 'function', 'function', 'function'],
  });
});

test('script permissions default to read-only and deny entity writes', async () => {
  const { runtime, calls } = setup();
  const denied = await runtime.run({ code: 'return await setEntity("uuid-1", "power", true);' });
  assert.equal(denied.ok, false);
  assert.equal(denied.error?.kind, 'denied');
  assert.match(denied.error?.message ?? '', /permission denied: entities\.write/);
  assert.equal(calls.length, 0);

  const allowed = await runtime.run({
    code: 'return await setEntity("uuid-1", "power", true);',
    permissions: permissions({ entities: { write: true } }),
  });
  assert.equal(allowed.ok, true);
  assert.equal(calls.length, 1);
});

test('script permissions gate entity reads and history', async () => {
  const { runtime } = setup({ historyQuery: query => ({ query }) });
  const readDenied = await runtime.run({
    code: 'return await getEntity("uuid-1", "power");',
    permissions: permissions({ entities: { read: false } }),
  });
  assert.equal(readDenied.error?.kind, 'denied');
  assert.match(readDenied.error?.message ?? '', /entities\.read/);

  const historyDenied = await runtime.run({
    code: 'return await queryHistory({ entityId: "uuid-1/power", from: 0, to: 1 });',
    permissions: permissions({ history: { read: false } }),
  });
  assert.equal(historyDenied.error?.kind, 'denied');
  assert.match(historyDenied.error?.message ?? '', /history\.read/);

  const historyAllowed = await runtime.run({
    code: 'return await queryHistory({ entityId: "uuid-1/power", from: 0, to: 1 });',
  });
  assert.equal(historyAllowed.ok, true);
  assert.deepEqual(historyAllowed.output, [{ query: { entityId: 'uuid-1/power', from: 0, to: 1 } }]);
});

test('script runtime exposes devices, entities and state as JSON-safe snapshots', async () => {
  const stateStore = {
    async load() {
      return { schemaVersion: 1, savedAt: 123, devices: [] };
    },
    async save() {},
    async exportJson() { return '{}'; },
    async importJson() {},
    async health() { return { ok: true as const, status: 'ok' as const }; },
    async close() {},
  };
  const { runtime } = setup({ stateStore });
  const result = await runtime.run({
    code: `return {
      devices: await devices(),
      entities: await entities("uuid-1"),
      allEntities: (await entities()).length,
      state: await state(),
    };`,
  });
  assert.equal(result.ok, true);
  const output = result.output as {
    devices: Array<Record<string, unknown>>;
    entities: Array<Record<string, unknown>>;
    allEntities: number;
    state: { savedAt: number };
  };
  assert.deepEqual(output.devices, [{
    id: 'uuid-1',
    name: 'Lamp',
    ip: '192.0.2.1',
    online: true,
    source: null,
    lastSeen: output.devices[0]?.lastSeen,
  }]);
  assert.equal(typeof output.devices[0]?.lastSeen, 'number');
  assert.equal(output.allEntities, 1);
  assert.equal(output.entities[0]?.key, 'power');
  assert.deepEqual(output.entities[0]?.get, {
    value: false,
    display: 'Off',
    status: 'live',
    updatedAt: 1,
    lastChanged: 1,
  });
  assert.equal(output.state.savedAt, 123);
});

test('script vars require permissions and persist in dataDirectory', async () => {
  const temp = await makeTempDir();
  try {
    const { runtime } = setup({ dataDirectory: temp.directory });
    const deniedWrite = await runtime.run({ code: 'return await vars.set("counter", 1);' });
    assert.equal(deniedWrite.error?.kind, 'denied');
    assert.match(deniedWrite.error?.message ?? '', /vars\.write/);

    const written = await runtime.run({
      code: 'await vars.set("counter", 5); await vars.set("flag", true); return await vars.get("counter");',
      permissions: permissions({ vars: { write: true } }),
    });
    assert.equal(written.ok, true);
    assert.equal(written.output, 5);

    const readDenied = await runtime.run({
      code: 'return await vars.get("counter");',
      permissions: permissions({ vars: { read: false } }),
    });
    assert.equal(readDenied.error?.kind, 'denied');

    const second = setup({ dataDirectory: temp.directory }).runtime;
    const read = await second.run({ code: 'return [await vars.get("counter"), await vars.get("flag"), await vars.get("missing")];' });
    assert.equal(read.ok, true);
    assert.deepEqual(read.output, [5, true, null]);

    for (const code of [
      'return await vars.set("1bad", 1);',
      'return await vars.set("name", null);',
      'return await vars.set("name", { nested: true });',
      'return await vars.get("bad name");',
    ]) {
      const invalid = await runtime.run({ code, permissions: permissions({ vars: { write: true } }) });
      assert.equal(invalid.ok, false, code);
    }
  } finally {
    await temp.cleanup();
  }
});

test('script files are isolated per script, validated and support atomic CRUD', async () => {
  const temp = await makeTempDir();
  try {
    const { runtime } = setup({ dataDirectory: temp.directory });
    const filesPerm = permissions({ files: { read: true, write: true } });
    const call = (code: string, scriptId = 7) => runtime.run({ code, scriptId, name: 'demo', permissions: filesPerm });

    const created = await call(`
      await files.write("note.txt", "hello");
      await files.write("data.json", { ok: true });
      return [await files.read("note.txt"), await files.read("data.json"), await files.list()];
    `);
    assert.equal(created.ok, true);
    assert.deepEqual(created.output, ['hello', '{"ok":true}', ['data.json', 'note.txt']]);

    const otherScript = await call('return await files.list();', 8);
    assert.equal(otherScript.ok, true);
    assert.deepEqual(otherScript.output, []);

    for (const badName of ['../escape', '/etc/passwd', 'a/b', '.', '..', 'bad name']) {
      const result = await call(`return await files.read(${JSON.stringify(badName)});`);
      assert.equal(result.ok, false, badName);
      assert.match(result.error?.message ?? '', /Invalid script file name/);
    }

    const removeMissing = await call('return await files.remove("missing.txt");');
    assert.equal(removeMissing.ok, true);
    assert.equal(removeMissing.output, false);
    const removeExisting = await call('return await files.remove("note.txt");');
    assert.equal(removeExisting.ok, true);
    assert.equal(removeExisting.output, true);
    const afterRemove = await call('return await files.list();');
    assert.deepEqual(afterRemove.output, ['data.json']);

    const readDenied = await runtime.run({
      code: 'return await files.read("data.json");',
      scriptId: 7,
      permissions: permissions({ files: { read: false } }),
    });
    assert.equal(readDenied.error?.kind, 'denied');
    assert.match(readDenied.error?.message ?? '', /files\.read/);

    const writeDenied = await runtime.run({
      code: 'return await files.write("x.txt", "x");',
      scriptId: 7,
      permissions: permissions({ files: { read: true, write: false } }),
    });
    assert.equal(writeDenied.error?.kind, 'denied');
    assert.match(writeDenied.error?.message ?? '', /files\.write/);
  } finally {
    await temp.cleanup();
  }
});

test('script files enforce size, quota and symlink safety', async () => {
  const temp = await makeTempDir();
  try {
    const { runtime } = setup({ dataDirectory: temp.directory });
    const filesPerm = permissions({ files: { read: true, write: true } });

    const tooLarge = await runtime.run({
      code: 'return await files.write("big.txt", "x".repeat(1024 * 1024 + 1));',
      scriptId: 1,
      permissions: filesPerm,
    });
    assert.equal(tooLarge.ok, false);
    assert.match(tooLarge.error?.message ?? '', /exceeds 1 MB limit/);

    const smallQuota = runtime.run({
      code: 'await files.write("a.txt", "x".repeat(1500)); return await files.write("b.txt", "y".repeat(1500));',
      scriptId: 2,
      permissions: permissions({ files: { read: true, write: true, quotaMb: 0.002 } }),
    });
    const quota = await smallQuota;
    assert.equal(quota.ok, false);
    assert.match(quota.error?.message ?? '', /quota exceeded/);

    const root = path.join(temp.directory, 'script-files', '3');
    await mkdir(root, { recursive: true });
    const outside = path.join(temp.directory, 'outside.txt');
    await writeFile(outside, 'secret', 'utf8');
    await symlink(outside, path.join(root, 'link.txt'));
    const symlinkRead = await runtime.run({
      code: 'return await files.read("link.txt");',
      scriptId: 3,
      permissions: filesPerm,
    });
    assert.equal(symlinkRead.ok, false);
    const symlinkList = await runtime.run({
      code: 'return await files.list();',
      scriptId: 3,
      permissions: filesPerm,
    });
    assert.equal(symlinkList.ok, true);
    assert.deepEqual(symlinkList.output, []);
  } finally {
    await temp.cleanup();
  }
});

const startHttpServer = async (handler: (request: IncomingMessage, response: ServerResponse) => void) => {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('bind failed');
  return {
    port: address.port,
    close: () => new Promise<void>((resolve, reject) => server.close(error => (error ? reject(error) : resolve()))),
  };
};

test('script HTTP is disabled by default and respects allowlist and methods', async () => {
  const temp = await makeTempDir();
  const server = await startHttpServer((request, response) => {
    if (request.url === '/json') {
      response.setHeader('content-type', 'application/json');
      response.setHeader('set-cookie', 'session=secret');
      response.setHeader('x-allowed', 'yes');
      response.end(JSON.stringify({ ok: true, path: request.url }));
      return;
    }
    if (request.url === '/redirect') {
      response.statusCode = 302;
      response.setHeader('location', '/json');
      response.end();
      return;
    }
    if (request.url === '/big') {
      response.end('x'.repeat(1024 * 1024 + 10));
      return;
    }
    if (request.url === '/slow') {
      setTimeout(() => response.end('late'), 500);
      return;
    }
    if (request.url === '/echo') {
      const chunks: Buffer[] = [];
      request.on('data', chunk => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ method: request.method, body: Buffer.concat(chunks).toString('utf8') }));
      });
      return;
    }
    response.end('plain');
  });
  try {
    const { runtime } = setup({ dataDirectory: temp.directory });
    const url = (pathname: string) => `http://127.0.0.1:${server.port}${pathname}`;
    const allow = permissions({
      http: { enabled: true, allow: [`127.0.0.1:${server.port}`], methods: ['GET', 'POST'] },
    });

    const disabled = await runtime.run({ code: `return await http.get(${JSON.stringify(url('/plain'))});` });
    assert.equal(disabled.error?.kind, 'denied');
    assert.match(disabled.error?.message ?? '', /http\.enabled/);

    const notAllowed = await runtime.run({
      code: 'return await http.get("http://example.com/");',
      permissions: allow,
    });
    assert.equal(notAllowed.error?.kind, 'denied');
    assert.match(notAllowed.error?.message ?? '', /http\.host/);

    const metadata = await runtime.run({
      code: 'return await http.get("http://169.254.169.254/latest/meta-data");',
      permissions: permissions({ http: { enabled: true, allow: ['169.254.169.254'] } }),
    });
    assert.equal(metadata.error?.kind, 'denied');
    assert.match(metadata.error?.message ?? '', /http\.host/);

    const json = await runtime.run({
      code: `return await http.get(${JSON.stringify(url('/json'))}, { headers: { "X-Test": "1" } });`,
      permissions: allow,
    });
    assert.equal(json.ok, true);
    const response = json.output as { ok: boolean; status: number; headers: Record<string, string>; text: string; json: unknown };
    assert.equal(response.ok, true);
    assert.equal(response.status, 200);
    assert.equal(response.headers['set-cookie'], undefined);
    assert.equal(response.headers['x-allowed'], 'yes');
    assert.deepEqual(response.json, { ok: true, path: '/json' });

    const redirect = await runtime.run({
      code: `return await http.get(${JSON.stringify(url('/redirect'))});`,
      permissions: allow,
    });
    assert.equal(redirect.ok, true);
    assert.equal((redirect.output as { ok: boolean }).ok, true);

    const post = await runtime.run({
      code: `return await http.post(${JSON.stringify(url('/echo'))}, { hello: "world" });`,
      permissions: allow,
    });
    assert.equal(post.ok, true);
    assert.deepEqual((post.output as { json: unknown }).json, {
      method: 'POST',
      body: '{"hello":"world"}',
    });

    const methodDenied = await runtime.run({
      code: `return await http.post(${JSON.stringify(url('/echo'))}, "x");`,
      permissions: permissions({ http: { enabled: true, allow: [`127.0.0.1:${server.port}`], methods: ['GET'] } }),
    });
    assert.equal(methodDenied.error?.kind, 'denied');
    assert.match(methodDenied.error?.message ?? '', /http\.method/);

    const bodyTooLarge = await runtime.run({
      code: `return await http.post(${JSON.stringify(url('/echo'))}, "x".repeat(65537));`,
      permissions: allow,
    });
    assert.equal(bodyTooLarge.ok, false);
    assert.match(bodyTooLarge.error?.message ?? '', /exceeds 64 KB/);

    const tooLarge = await runtime.run({
      code: `return await http.get(${JSON.stringify(url('/big'))});`,
      permissions: allow,
    });
    assert.equal(tooLarge.ok, true);
    const big = tooLarge.output as { ok: boolean; error?: string };
    assert.equal(big.ok, false);
    assert.match(big.error ?? '', /1 MB/);

    const timedOut = await runtime.run({
      code: `return await http.get(${JSON.stringify(url('/slow'))}, { timeoutMs: 100 });`,
      permissions: allow,
    });
    assert.equal(timedOut.ok, true);
    const slow = timedOut.output as { ok: boolean; error?: string };
    assert.equal(slow.ok, false);
    assert.match(slow.error ?? '', /timed out/i);
  } finally {
    await server.close();
    await temp.cleanup();
  }
});

test('script HTTP blocks redirects to hosts outside the allowlist', async () => {
  const other = await startHttpServer((_request, response) => response.end('secret'));
  const server = await startHttpServer((_request, response) => {
    response.statusCode = 302;
    response.setHeader('location', `http://127.0.0.1:${other.port}/secret`);
    response.end();
  });
  try {
    const { runtime } = setup();
    const result = await runtime.run({
      code: `return await http.get("http://127.0.0.1:${server.port}/");`,
      permissions: permissions({ http: { enabled: true, allow: [`127.0.0.1:${server.port}`] } }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.error?.kind, 'denied');
    assert.match(result.error?.message ?? '', /http\.host/);
  } finally {
    await server.close();
    await other.close();
  }
});

test('scripts.call runs an isolated target with args, logs and intersected permissions', async () => {
  const temp = await makeTempDir();
  try {
    const scripts: IScriptRecord[] = [
      {
        id: 1,
        name: 'echo',
        code: 'console.log("target log"); return args;',
        timeoutMs: 1_000,
        memoryMb: 16,
        permissions: permissions({ entities: { read: true, write: false } }),
      },
      {
        id: 2,
        name: 'writer',
        code: 'await setEntity("uuid-1", "power", true); return "wrote";',
        permissions: permissions({ entities: { read: true, write: true } }),
      },
      {
        id: 3,
        name: 'slow',
        code: 'while (true) {}',
        timeoutMs: 100,
        permissions: permissions({}),
      },
      {
        id: 4,
        name: 'self',
        code: 'return await call("self");',
        permissions: permissions({ scripts: { call: true, allow: ['*'] } }),
      },
    ];
    const { runtime, calls } = setup({ dataDirectory: temp.directory, scripts });
    const callPerm = permissions({ scripts: { call: true, allow: ['*'] } });

    const denied = await runtime.run({ code: 'return await call("echo");' });
    assert.equal(denied.error?.kind, 'denied');
    assert.match(denied.error?.message ?? '', /scripts\.call/);

    const allowDenied = await runtime.run({
      code: 'return await call("echo");',
      permissions: permissions({ scripts: { call: true, allow: ['writer'] } }),
    });
    assert.equal(allowDenied.error?.kind, 'denied');
    assert.match(allowDenied.error?.message ?? '', /scripts\.allow/);

    const called = await runtime.run({
      code: 'console.log("caller log"); return await call("echo", 1, "a", { ok: true });',
      permissions: callPerm,
      timeoutMs: 1_000,
    });
    assert.equal(called.ok, true);
    assert.deepEqual(called.logs, [{ level: 'info', message: 'caller log' }]);
    const wrapper = called.output as { ok: boolean; result: unknown; logs: Array<{ message: string }> };
    assert.equal(wrapper.ok, true);
    assert.deepEqual(wrapper.result, [1, 'a', { ok: true }]);
    assert.deepEqual(wrapper.logs, [{ level: 'info', message: 'target log' }]);

    const intersectionDenied = await runtime.run({
      code: 'return await call("writer");',
      permissions: callPerm,
    });
    assert.equal(intersectionDenied.ok, true);
    const deniedTarget = intersectionDenied.output as { ok: boolean; error: { kind: string; message: string } };
    assert.equal(deniedTarget.ok, false);
    assert.equal(deniedTarget.error.kind, 'denied');
    assert.match(deniedTarget.error.message, /entities\.write/);

    const intersectionAllowed = await runtime.run({
      code: 'return await call("writer");',
      permissions: permissions({ entities: { write: true }, scripts: { call: true, allow: ['*'] } }),
    });
    assert.equal(intersectionAllowed.ok, true);
    assert.equal((intersectionAllowed.output as { ok: boolean; result: string }).result, 'wrote');
    assert.equal(calls.length, 1);

    const recursion = await runtime.run({
      name: 'self',
      code: 'return await call("self");',
      permissions: callPerm,
    });
    assert.equal(recursion.ok, false);
    assert.match(recursion.error?.message ?? '', /recursion/i);

    const tooDeep = await runtime.run({
      depth: 4,
      code: 'return await call("echo");',
      permissions: callPerm,
    });
    assert.equal(tooDeep.ok, false);
    assert.match(tooDeep.error?.message ?? '', /depth/i);

    const missing = await runtime.run({
      code: 'return await call("missing");',
      permissions: callPerm,
    });
    assert.equal(missing.ok, true);
    const missingWrapper = missing.output as { ok: boolean; error: { message: string } };
    assert.equal(missingWrapper.ok, false);
    assert.match(missingWrapper.error.message, /not found/i);

    const slow = await runtime.run({
      code: 'return await call("slow");',
      permissions: callPerm,
      timeoutMs: 1_000,
    });
    assert.equal(slow.ok, true);
    const slowWrapper = slow.output as { ok: boolean; error: { kind: string } };
    assert.equal(slowWrapper.ok, false);
    assert.equal(slowWrapper.error.kind, 'timeout');

    const argsTooLarge = await runtime.run({
      code: 'return await call("echo", "x".repeat(20000));',
      permissions: callPerm,
    });
    assert.equal(argsTooLarge.ok, false);
    assert.match(argsTooLarge.error?.message ?? '', /too large/i);

    const alive = await runtime.run({ code: 'return "alive";' });
    assert.equal(alive.ok, true);
  } finally {
    await temp.cleanup();
  }
});

test('script runtime limits concurrent runs and active memory for top-level scripts', async () => {
  const { runtime } = setup();
  const starts: number[] = [];
  const results = await Promise.all(
    [0, 1, 2].map(async index => {
      const result = await runtime.run({
        code: 'console.log(String(now())); await sleep(150); return "done";',
        memoryMb: 64,
        timeoutMs: 2_000,
      });
      const logged = Number(result.logs[0]?.message ?? '0');
      starts.push(logged);
      return result;
    }),
  );
  for (const result of results) {
    assert.equal(result.ok, true);
    assert.equal(result.output, 'done');
  }
  starts.sort((a, b) => a - b);
  assert.equal(starts.length, 3);
  assert.ok(starts[2]! - starts[0]! >= 100, `expected queued start, got ${starts.join(',')}`);
});

test('script runtime does not queue nested scripts.call invocations', async () => {
  const scripts: IScriptRecord[] = [
    {
      id: 1,
      name: 'child',
      code: 'await sleep(100); return "child";',
      timeoutMs: 1_000,
      memoryMb: 32,
      permissions: permissions({}),
    },
  ];
  const { runtime } = setup({ scripts });
  const callPerm = permissions({ scripts: { call: true, allow: ['*'] } });
  const results = await Promise.all([
    runtime.run({ code: 'return await call("child");', permissions: callPerm, memoryMb: 32, timeoutMs: 1_000 }),
    runtime.run({ code: 'return await call("child");', permissions: callPerm, memoryMb: 32, timeoutMs: 1_000 }),
  ]);
  for (const result of results) {
    assert.equal(result.ok, true);
    const wrapper = result.output as { ok: boolean; result: string };
    assert.equal(wrapper.ok, true);
    assert.equal(wrapper.result, 'child');
  }
});
