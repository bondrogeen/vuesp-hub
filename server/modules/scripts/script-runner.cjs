/* eslint-disable @typescript-eslint/no-require-imports -- Node CJS sandbox entry, bundlers are not involved */
const { randomUUID } = require('node:crypto');
const { getQuickJS } = require('quickjs-emscripten');

const MAX_LOGS = 100;
const MAX_LOG_BYTES = 2_000;
const MAX_RPC_ARGS_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 64_000;
const MAX_SLEEP_MS = 30_000;
const MAX_TIMEOUT_MS = 30_000;
const MIN_TIMEOUT_MS = 100;
const DEFAULT_TIMEOUT_MS = 2_000;
const MIN_MEMORY_MB = 8;
const MAX_MEMORY_MB = 64;
const DEFAULT_MEMORY_MB = 16;
const MAX_STACK_BYTES = 512 * 1024;

let logCount = 0;
let runStarted = false;
let active = null;
let reportFatal = null;

const sendLog = (level, message) => {
  if (logCount >= MAX_LOGS) return;
  logCount += 1;
  const payload = {
    type: 'log',
    level: String(level ?? 'info').slice(0, 32),
    message: String(message ?? '').slice(0, MAX_LOG_BYTES),
  };
  try {
    process.send?.(payload);
  } catch {
    // Logging must never crash the runner.
  }
};

const sendPayload = payload => new Promise(resolve => {
  if (!process.send) {
    resolve();
    return;
  }
  try {
    process.send(payload, () => resolve());
  } catch {
    resolve();
  }
});

const formatLogValue = value => {
  if (typeof value === 'string') return value;
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
};

const clampNumber = (value, fallback, min, max) => {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return Math.min(Math.max(Math.trunc(number), min), max);
};

const executeRun = async message => {
  const code = typeof message.code === 'string' ? message.code : '';
  const timeoutMs = clampNumber(message.timeoutMs, DEFAULT_TIMEOUT_MS, MIN_TIMEOUT_MS, MAX_TIMEOUT_MS);
  const memoryMb = clampNumber(message.memoryMb, DEFAULT_MEMORY_MB, MIN_MEMORY_MB, MAX_MEMORY_MB);
  const inputArgs = Array.isArray(message.args) ? message.args : [];
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;

  let runtime;
  let context;
  let finished = false;
  let aborted = false;
  let timeoutHit = false;
  let deadlineTimer;
  const pending = new Map();
  const timers = new Set();
  let resolveOutcome;
  const outcomePromise = new Promise(resolve => {
    resolveOutcome = resolve;
  });

  const clearTimers = () => {
    if (deadlineTimer) clearTimeout(deadlineTimer);
    deadlineTimer = undefined;
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  };

  const cleanup = () => {
    clearTimers();
    for (const deferred of pending.values()) {
      try {
        deferred.dispose();
      } catch {
        // Ignore disposed handles during cleanup.
      }
    }
    pending.clear();
    if (context) {
      try {
        context.dispose();
      } catch {
        // Context may already be disposed after an OOM.
      }
      context = undefined;
    }
    if (runtime) {
      try {
        runtime.dispose();
      } catch {
        // Runtime may already be disposed after an OOM.
      }
      runtime = undefined;
    }
  };

  const finish = outcome => {
    if (finished) return;
    finished = true;
    aborted = true;
    const payload = outcome.ok
      ? { type: 'result', result: outcome.result }
      : { type: 'error', message: outcome.message, kind: outcome.kind };
    cleanup();
    resolveOutcome(payload);
  };

  const errorMessage = error => {
    if (error && typeof error === 'object' && 'message' in error) return String(error.message);
    return String(error);
  };

  const finishError = error => {
    if (finished) return;
    if (timeoutHit || (Date.now() >= deadline && /interrupted/i.test(errorMessage(error)))) {
      finish({ ok: false, message: `Script timed out after ${timeoutMs} ms`, kind: 'timeout' });
      return;
    }
    const text = errorMessage(error) || 'Script failed';
    const kind = /permission denied:/i.test(text) ? 'denied' : 'runtime';
    finish({ ok: false, message: text, kind });
  };

  reportFatal = finishError;

  try {
    const QuickJS = await getQuickJS();
    runtime = QuickJS.newRuntime();
    runtime.setMemoryLimit(memoryMb * 1024 * 1024);
    runtime.setMaxStackSize(MAX_STACK_BYTES);
    runtime.setInterruptHandler(() => {
      if (aborted || finished) return true;
      if (Date.now() >= deadline) {
        timeoutHit = true;
        aborted = true;
        return true;
      }
      return false;
    });
    context = runtime.newContext();
  } catch (error) {
    finishError(error);
    return await outcomePromise;
  }

  deadlineTimer = setTimeout(() => {
    if (finished) return;
    timeoutHit = true;
    aborted = true;
    finish({ ok: false, message: `Script timed out after ${timeoutMs} ms`, kind: 'timeout' });
  }, Math.max(0, deadline - Date.now()));

  try {
    // Sparse arrays with a huge length consume no memory in QuickJS; keep them bounded.
    const prelude = context.evalCode(`(() => {
      const NativeArray = globalThis.Array;
      const MAX_ARRAY_LENGTH = 10000000;
      const SandboxArray = function (...args) {
        if (args.length === 1 && typeof args[0] === 'number' && args[0] > MAX_ARRAY_LENGTH) {
          throw new RangeError('Array length exceeds sandbox limit');
        }
        return new NativeArray(...args);
      };
      SandboxArray.prototype = NativeArray.prototype;
      if (Object.setPrototypeOf) Object.setPrototypeOf(SandboxArray, NativeArray);
      globalThis.Array = SandboxArray;
    })();`, 'prelude.js');
    context.unwrapResult(prelude).dispose();
  } catch (error) {
    finishError(error);
    return await outcomePromise;
  }

  const jsonToHandle = (value, depth = 0) => {
    if (depth > 64) throw new Error('Value is nested too deeply');
    if (value === null) return context.null;
    if (value === undefined) return context.undefined;
    if (typeof value === 'boolean') return value ? context.true : context.false;
    if (typeof value === 'number') return context.newNumber(value);
    if (typeof value === 'string') return context.newString(value);
    if (Array.isArray(value)) {
      const handle = context.newArray();
      for (let index = 0; index < value.length; index += 1) {
        const item = jsonToHandle(value[index], depth + 1);
        try {
          context.setProp(handle, index, item);
        } finally {
          item.dispose();
        }
      }
      return handle;
    }
    if (typeof value === 'object') {
      const handle = context.newObject();
      for (const [key, itemValue] of Object.entries(value)) {
        if (itemValue === undefined) continue;
        const item = jsonToHandle(itemValue, depth + 1);
        try {
          context.setProp(handle, key, item);
        } finally {
          item.dispose();
        }
      }
      return handle;
    }
    return context.undefined;
  };

  const toJsonArguments = handles => {
    const values = handles.map(handle => context.dump(handle));
    let text;
    try {
      text = JSON.stringify(values);
    } catch {
      throw new Error('RPC arguments must be JSON-serializable');
    }
    if (text === undefined) throw new Error('RPC arguments must be JSON-serializable');
    if (text.length > MAX_RPC_ARGS_BYTES) throw new Error('RPC arguments are too large');
    return JSON.parse(text);
  };

  const rpc = (method, args) => {
    if (aborted || finished) throw new Error('Script aborted');
    if (!process.send) throw new Error('Host IPC is unavailable');
    const deferred = context.newPromise();
    const id = randomUUID();
    pending.set(id, deferred);
    try {
      process.send({ type: 'rpc', id, method, args });
    } catch {
      pending.delete(id);
      try {
        deferred.dispose();
      } catch {
        // Ignore cleanup errors.
      }
      throw new Error('Host RPC failed');
    }
    return deferred.handle;
  };

  const hostRpc = (name, method) => context.newFunction(name, (...handles) => rpc(method, toJsonArguments(handles)));

  const setGlobal = (name, handle) => {
    context.setProp(context.global, name, handle);
    handle.dispose();
  };

  const defineMethod = (target, property, name, method) => {
    const handle = hostRpc(name, method);
    context.setProp(target, property, handle);
    handle.dispose();
  };

  const pump = () => {
    if (finished || aborted) return;
    try {
      context.unwrapResult(runtime.executePendingJobs());
    } catch (error) {
      finishError(error);
    }
  };

  const handleRpcResult = message => {
    if (finished || aborted) return;
    const deferred = pending.get(message.id);
    if (!deferred) return;
    pending.delete(message.id);
    try {
      if (message.error !== undefined) {
        const errorHandle = context.newError(String(message.error));
        try {
          deferred.reject(errorHandle);
        } finally {
          errorHandle.dispose();
        }
      } else {
        const valueHandle = jsonToHandle(message.result === undefined ? null : message.result);
        try {
          deferred.resolve(valueHandle);
        } finally {
          valueHandle.dispose();
        }
      }
      deferred.dispose();
    } catch (error) {
      try {
        deferred.dispose();
      } catch {
        // Ignore cleanup errors.
      }
      finishError(error);
      return;
    }
    pump();
  };

  active = { handleRpcResult };

  try {
    const consoleHandle = context.newObject();
    const createLogFunction = name => context.newFunction(name, (...handles) => {
      if (handles.length >= 2) {
        const level = formatLogValue(context.dump(handles[0]));
        const message = handles.slice(1).map(handle => formatLogValue(context.dump(handle))).join(' ');
        sendLog(level, message);
        return;
      }
      const message = handles.length ? formatLogValue(context.dump(handles[0])) : '';
      sendLog('info', message);
    });
    const consoleLog = createLogFunction('log');
    context.setProp(consoleHandle, 'log', consoleLog);
    consoleLog.dispose();

    for (const [level, method] of [['warn', 'warn'], ['error', 'error']]) {
      const handle = context.newFunction(method, (...handles) => {
        sendLog(level, handles.map(item => formatLogValue(context.dump(item))).join(' '));
      });
      context.setProp(consoleHandle, method, handle);
      handle.dispose();
    }
    context.setProp(context.global, 'console', consoleHandle);
    consoleHandle.dispose();

    setGlobal('log', createLogFunction('log'));

    const nowHandle = context.newFunction('now', () => context.newNumber(Date.now()));
    setGlobal('now', nowHandle);

    const sleepHandle = context.newFunction('sleep', msHandle => {
      if (aborted || finished) throw new Error('Script aborted');
      const raw = context.getNumber(msHandle);
      const ms = Math.min(
        Math.max(Number.isFinite(raw) ? Math.floor(raw) : 0, 0),
        Math.min(timeoutMs, MAX_SLEEP_MS),
      );
      const deferred = context.newPromise();
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (finished || aborted) return;
        try {
          deferred.resolve();
          deferred.dispose();
        } catch (error) {
          finishError(error);
          return;
        }
        pump();
      }, ms);
      timers.add(timer);
      return deferred.handle;
    });
    setGlobal('sleep', sleepHandle);

    setGlobal('getEntity', hostRpc('getEntity', 'getEntity'));
    setGlobal('setEntity', hostRpc('setEntity', 'setEntity'));
    setGlobal('queryHistory', hostRpc('queryHistory', 'queryHistory'));
    setGlobal('devices', hostRpc('devices', 'devices'));
    setGlobal('entities', hostRpc('entities', 'entities'));
    setGlobal('state', hostRpc('state', 'state'));
    setGlobal('call', hostRpc('call', 'scripts.call'));

    const varsHandle = context.newObject();
    defineMethod(varsHandle, 'get', 'get', 'vars.get');
    defineMethod(varsHandle, 'set', 'set', 'vars.set');
    context.setProp(context.global, 'vars', varsHandle);
    varsHandle.dispose();

    const filesHandle = context.newObject();
    defineMethod(filesHandle, 'read', 'read', 'files.read');
    defineMethod(filesHandle, 'write', 'write', 'files.write');
    defineMethod(filesHandle, 'list', 'list', 'files.list');
    defineMethod(filesHandle, 'remove', 'remove', 'files.remove');
    context.setProp(context.global, 'files', filesHandle);
    filesHandle.dispose();

    const httpHandle = context.newObject();
    defineMethod(httpHandle, 'get', 'get', 'http.get');
    defineMethod(httpHandle, 'post', 'post', 'http.post');
    defineMethod(httpHandle, 'request', 'request', 'http.request');
    context.setProp(context.global, 'http', httpHandle);
    httpHandle.dispose();

    const scriptsHandle = context.newObject();
    defineMethod(scriptsHandle, 'call', 'call', 'scripts.call');
    context.setProp(context.global, 'scripts', scriptsHandle);
    scriptsHandle.dispose();

    const argsHandle = jsonToHandle(inputArgs);
    context.setProp(context.global, 'args', argsHandle);
    argsHandle.dispose();
  } catch (error) {
    finishError(error);
    return await outcomePromise;
  }

  let promiseHandle;
  try {
    const evaluated = context.evalCode(`(async () => {\n${code}\n})()`, 'script.js');
    promiseHandle = context.unwrapResult(evaluated);
  } catch (error) {
    finishError(error);
    return await outcomePromise;
  }

  let nativePromise;
  try {
    nativePromise = context.resolvePromise(promiseHandle);
  } catch (error) {
    promiseHandle.dispose();
    finishError(error);
    return await outcomePromise;
  }
  promiseHandle.dispose();

  nativePromise.then(
    settled => {
      if (finished || aborted) {
        try {
          if (settled && 'error' in settled && settled.error) settled.error.dispose?.();
          else if (settled && 'value' in settled) settled.value?.dispose?.();
        } catch {
          // Context may already be disposed after a timeout or error.
        }
        return;
      }
      if (settled.error) {
        let error;
        try {
          context.unwrapResult(settled);
        } catch (caught) {
          error = caught;
        }
        finishError(error);
        return;
      }
      let valueHandle;
      try {
        valueHandle = context.unwrapResult(settled);
        const output = valueHandle.consume(handle => context.dump(handle));
        let serialized;
        try {
          serialized = JSON.stringify(output === undefined ? null : output);
        } catch {
          finish({ ok: false, message: 'Script output is not JSON-serializable', kind: 'output' });
          return;
        }
        if (serialized === undefined) {
          finish({ ok: false, message: 'Script output is not JSON-serializable', kind: 'output' });
          return;
        }
        if (serialized.length > MAX_OUTPUT_BYTES) {
          finish({ ok: false, message: 'Script output is too large', kind: 'output' });
          return;
        }
        const result = output === undefined ? undefined : JSON.parse(serialized);
        finish({ ok: true, result });
      } catch (error) {
        finishError(error);
      }
    },
    error => finishError(error),
  );

  pump();
  return await outcomePromise;
};

process.on('message', message => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'rpc_result') {
    active?.handleRpcResult(message);
    return;
  }
  if (message.type !== 'run' || runStarted) return;
  runStarted = true;
  void executeRun(message)
    .then(async payload => {
      cleanupActive();
      await sendPayload(payload);
      if (process.connected) process.disconnect();
    })
    .catch(error => {
      void sendPayload({ type: 'error', message: error instanceof Error ? error.message : String(error), kind: 'runtime' })
        .then(() => {
          if (process.connected) process.disconnect();
        });
    });
});

function cleanupActive() {
  active = null;
  reportFatal = null;
}

const handleFatal = error => {
  if (reportFatal) {
    reportFatal(error);
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  void sendPayload({ type: 'error', message, kind: /permission denied:/i.test(message) ? 'denied' : 'runtime' })
    .then(() => {
      if (process.connected) process.disconnect();
    });
};

process.on('uncaughtException', handleFatal);
process.on('unhandledRejection', handleFatal);
