import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { ActionService } from './actionService.ts';
import type { IHistoryStore } from './historyStore.ts';
import type { IEntity, ObjectRegistry } from './objectRegistry.ts';
import type { IStateStore } from './stateStore.ts';
import {
  intersectPermissions,
  isHostAllowed,
  normalizePermissions,
  type IScriptPermissions,
} from './scriptPermissions.ts';
import { errorMessage } from '@root/shared/errors.ts';

export interface IScriptRecord {
  id: number;
  name: string;
  code: string;
  timeoutMs?: number;
  memoryMb?: number;
  enabled?: boolean;
  permissions?: unknown;
}

export interface IScriptStoreLookup {
  getByName(name: string): Promise<IScriptRecord | null>;
}

export interface IScriptRunOptions {
  code: string;
  scriptId?: number;
  name?: string;
  timeoutMs?: number;
  memoryMb?: number;
  permissions?: IScriptPermissions;
  dataDirectory?: string;
  callStack?: string[];
  depth?: number;
  args?: unknown[];
  onLog?: (level: string, message: string) => void;
}

export type TScriptErrorKind = 'timeout' | 'runtime' | 'denied' | 'output';

export interface IScriptRunResult {
  ok: boolean;
  durationMs: number;
  output?: unknown;
  logs: Array<{ level: string; message: string }>;
  error?: { message: string; kind: TScriptErrorKind };
}

export interface IScriptRuntimeOptions {
  registry: ObjectRegistry;
  actions: ActionService;
  history?: IHistoryStore;
  stateStore?: IStateStore;
  dataDirectory?: string;
  scripts?: IScriptStoreLookup;
  runnerPath: string;
}

interface IRunState {
  permissions: IScriptPermissions;
  scriptId?: number;
  name?: string;
  dataDirectory?: string;
  callStack: string[];
  depth: number;
  deadline: number;
}

type TSlotResult = 'ok' | 'full' | 'timeout';

interface IQueueEntry {
  memory: number;
  resolve: (result: TSlotResult) => void;
  timer: NodeJS.Timeout;
}

const MAX_CODE = 256_000;
const MAX_OUTPUT = 64_000;
const MAX_TIMEOUT = 30_000;
const MIN_TIMEOUT = 100;
const DEFAULT_TIMEOUT = 2_000;
const MAX_MEMORY = 64;
const MIN_MEMORY = 8;
const DEFAULT_MEMORY = 16;
const MAX_LOGS = 100;
const MAX_LOG_MESSAGE = 2_000;
const MAX_ARGS_BYTES = 64 * 1024;
const MAX_CALL_ARG_BYTES = 16 * 1024;
const MAX_CALL_DEPTH = 4;
const MAX_CONCURRENT_RUNS = 2;
const MAX_ACTIVE_MEMORY_MB = 64;
const MAX_QUEUE = 32;
const QUEUE_TIMEOUT_MS = 10_000;
const MAX_VARS_BYTES = 256 * 1024;
const MAX_VARS_COUNT = 1_000;
const VAR_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,31}$/;
const SCRIPT_FILE_NAME_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_HTTP_BODY = 64 * 1024;
const MAX_HTTP_RESPONSE = 1024 * 1024;
const DEFAULT_HTTP_TIMEOUT = 8_000;
const MAX_HTTP_TIMEOUT = 10_000;
const MAX_REDIRECTS = 4;
const METADATA_HOST = '169.254.169.254';
const FORBIDDEN_REQUEST_HEADERS = new Set(['cookie', 'host', 'content-length', 'connection', 'transfer-encoding']);
const SENSITIVE_RESPONSE_HEADERS = new Set(['set-cookie', 'cookie', 'authorization', 'proxy-authorization']);
const fallbackVars = new Map<string, string | number | boolean>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const requirePermission = (allowed: boolean, capability: string): void => {
  if (!allowed) throw new Error(`permission denied: ${capability}`);
};

const toJsonValue = (value: unknown): unknown => {
  if (value === undefined) return null;
  let text: string | undefined;
  try {
    text = JSON.stringify(value);
  } catch {
    throw new Error('RPC result is not JSON-serializable');
  }
  if (text === undefined) throw new Error('RPC result is not JSON-serializable');
  return JSON.parse(text) as unknown;
};

const resolveErrorKind = (hint: unknown, message: string): TScriptErrorKind => {
  if (hint === 'timeout' || hint === 'runtime' || hint === 'denied' || hint === 'output') return hint;
  if (/permission denied:/i.test(message)) return 'denied';
  return 'runtime';
};

const quickJsReadPaths = (runnerPath: string): string[] => {
  const paths = new Set<string>();
  try {
    const requireFromRunner = createRequire(path.join(path.dirname(runnerPath), 'script-runner.cjs'));
    for (const packageName of [
      'quickjs-emscripten/package.json',
      'quickjs-emscripten-core/package.json',
      '@jitl/quickjs-wasmfile-release-sync/package.json',
      '@jitl/quickjs-ffi-types/package.json',
    ]) {
      try {
        const packagePath = requireFromRunner.resolve(packageName);
        paths.add(path.dirname(packagePath));
        const nodeModules = path.dirname(path.dirname(packagePath));
        if (path.basename(nodeModules) === 'node_modules') paths.add(nodeModules);
      } catch {
        // Optional dependency resolution; the main package is still allowed below.
      }
    }
  } catch {
    // Permission flags will still include the runner itself.
  }
  return [...paths];
};

const clampNumber = (value: unknown, fallback: number, min: number, max: number): number => {
  const number = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback;
  return Math.min(Math.max(number, min), max);
};

const validateVarName = (value: unknown): string => {
  if (typeof value !== 'string' || !VAR_NAME_PATTERN.test(value)) {
    throw new Error('Invalid variable name');
  }
  return value;
};

const validateVarValue = (value: unknown): string | number | boolean => {
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error('Variable value must be a number, string or boolean');
};

const validateScriptFileName = (value: unknown): string => {
  if (
    typeof value !== 'string'
    || !SCRIPT_FILE_NAME_PATTERN.test(value)
    || value === '.'
    || value === '..'
    || value.includes('/')
    || value.includes('\\')
    || path.isAbsolute(value)
  ) {
    throw new Error('Invalid script file name');
  }
  return value;
};

/** One process per invocation; workers are not reused across scripts. */
export class ScriptRuntime {
  private readonly registry: ObjectRegistry;
  private readonly actions: ActionService;
  private readonly history?: IHistoryStore;
  private readonly stateStore?: IStateStore;
  private readonly dataDirectory?: string;
  private readonly scripts?: IScriptStoreLookup;
  private readonly runnerPath: string;
  private activeRuns = 0;
  private activeMemoryMb = 0;
  private readonly queue: IQueueEntry[] = [];

  constructor({ registry, actions, history, stateStore, dataDirectory, scripts, runnerPath }: IScriptRuntimeOptions) {
    this.registry = registry;
    this.actions = actions;
    this.history = history;
    this.stateStore = stateStore;
    this.dataDirectory = dataDirectory;
    this.scripts = scripts;
    this.runnerPath = runnerPath;
  }

  async run(options: IScriptRunOptions): Promise<IScriptRunResult> {
    const started = Date.now();
    const logs: Array<{ level: string; message: string }> = [];
    const timeout = clampNumber(options.timeoutMs, DEFAULT_TIMEOUT, MIN_TIMEOUT, MAX_TIMEOUT);
    const memory = clampNumber(options.memoryMb, DEFAULT_MEMORY, MIN_MEMORY, MAX_MEMORY);
    const { code, onLog } = options;

    if (typeof code !== 'string' || !code.trim()) return this.error(started, logs, 'Script is empty', 'runtime');
    if (code.length > MAX_CODE) return this.error(started, logs, 'Script is too large', 'runtime');

    let permissions: IScriptPermissions;
    try {
      permissions = normalizePermissions(options.permissions);
    } catch (error) {
      return this.error(started, logs, errorMessage(error), 'runtime');
    }

    let args: unknown[] = [];
    if (options.args !== undefined) {
      if (!Array.isArray(options.args)) return this.error(started, logs, 'Script arguments must be an array', 'runtime');
      try {
        const serialized = JSON.stringify(options.args);
        if (serialized === undefined) throw new Error('not serializable');
        if (serialized.length > MAX_ARGS_BYTES) return this.error(started, logs, 'Script arguments are too large', 'runtime');
        args = JSON.parse(serialized) as unknown[];
      } catch {
        return this.error(started, logs, 'Script arguments must be JSON-serializable', 'runtime');
      }
    }

    const dataDirectory = options.dataDirectory ?? this.dataDirectory;
    const callStack = [...(options.callStack ?? [])];
    const ownLabel = options.name?.trim() || (options.scriptId !== undefined ? String(options.scriptId) : '');
    if (ownLabel && !callStack.includes(ownLabel)) callStack.push(ownLabel);
    const state: IRunState = {
      permissions,
      ...(options.scriptId !== undefined ? { scriptId: options.scriptId } : {}),
      ...(options.name ? { name: options.name } : {}),
      ...(dataDirectory ? { dataDirectory } : {}),
      callStack,
      depth: options.depth ?? 0,
      deadline: started + timeout,
    };

    const isTopLevel = state.depth === 0 && !(options.callStack?.length);
    let slotAcquired = false;
    if (isTopLevel) {
      const slot = await this.acquireSlot(memory);
      if (slot === 'full') return this.error(started, logs, 'script queue is full', 'runtime');
      if (slot === 'timeout') return this.error(started, logs, 'script queue timeout', 'runtime');
      slotAcquired = true;
    }

    try {
      const readPaths = quickJsReadPaths(this.runnerPath);
      const child = fork(this.runnerPath, [], {
        execArgv: [
          '--permission',
          `--allow-fs-read=${this.runnerPath}`,
          ...readPaths.map(readPath => `--allow-fs-read=${readPath}`),
          `--max-old-space-size=${memory}`,
        ],
        env: {
          PATH: process.env.PATH ?? '',
          LANG: process.env.LANG ?? 'C',
          LC_ALL: process.env.LC_ALL ?? '',
        },
        silent: true,
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });

      return await new Promise<IScriptRunResult>(resolve => {
        let settled = false;
        const finish = (result: IScriptRunResult): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.removeAllListeners();
          if (child.connected) {
            try {
              child.disconnect();
            } catch {
              // Channel may already be closed.
            }
          }
          if (!child.killed) child.kill('SIGKILL');
          resolve(result);
        };
        const fail = (message: string, kind: TScriptErrorKind): void => {
          finish(this.error(started, logs, message, kind));
        };
        const sendToChild = (payload: Record<string, unknown>): void => {
          if (settled || !child.connected) return;
          try {
            child.send?.(payload);
          } catch {
            // Child exited between the connection check and send.
          }
        };

        const timer = setTimeout(() => fail(`Script timed out after ${timeout} ms`, 'timeout'), timeout);
        child.on('error', error => fail(error.message, 'runtime'));
        child.on('exit', (exitCode, signal) => {
          if (!settled) fail(`Script process exited with code ${String(exitCode ?? signal)}`, 'runtime');
        });
        child.on('message', async (message: unknown) => {
          if (!message || typeof message !== 'object') return;
          const data = message as Record<string, unknown>;
          if (data.type === 'log') {
            const entry = {
              level: String(data.level ?? 'info'),
              message: String(data.message ?? '').slice(0, MAX_LOG_MESSAGE),
            };
            if (logs.length < MAX_LOGS) logs.push(entry);
            onLog?.(entry.level, entry.message);
            return;
          }
          if (data.type === 'rpc') {
            const id = data.id;
            const method = String(data.method ?? '');
            const rpcArgs = Array.isArray(data.args) ? data.args : [];
            try {
              const result = toJsonValue(await this.handleRpc(method, rpcArgs, state));
              sendToChild({ type: 'rpc_result', id, result });
            } catch (error) {
              sendToChild({ type: 'rpc_result', id, error: errorMessage(error) });
            }
            return;
          }
          if (data.type === 'result') {
            const output = data.result;
            let serialized: string;
            try {
              serialized = JSON.stringify(output ?? null);
            } catch {
              fail('Script output is not JSON-serializable', 'output');
              return;
            }
            if (serialized.length > MAX_OUTPUT) {
              fail('Script output is too large', 'output');
              return;
            }
            finish({ ok: true, durationMs: Date.now() - started, output, logs });
            return;
          }
          if (data.type === 'error') {
            const message = String(data.message ?? 'Script failed');
            fail(message, resolveErrorKind(data.kind, message));
          }
        });

        sendToChild({
          type: 'run',
          code,
          timeoutMs: timeout,
          memoryMb: memory,
          args,
          ...(options.scriptId !== undefined ? { scriptId: options.scriptId } : {}),
          ...(options.name ? { name: options.name } : {}),
          permissions,
          ...(dataDirectory ? { dataDirectory } : {}),
          callStack,
          depth: state.depth,
        });
      });
    } finally {
      if (slotAcquired) this.releaseSlot(memory);
    }
  }

  private acquireSlot(memory: number): Promise<TSlotResult> {
    if (!this.hasCapacity(memory)) {
      if (this.queue.length >= MAX_QUEUE) return Promise.resolve('full');
      return new Promise<TSlotResult>(resolve => {
        const entry: IQueueEntry = {
          memory,
          resolve,
          timer: setTimeout(() => {
            const index = this.queue.indexOf(entry);
            if (index >= 0) this.queue.splice(index, 1);
            resolve('timeout');
          }, QUEUE_TIMEOUT_MS),
        };
        this.queue.push(entry);
      });
    }
    this.activeRuns += 1;
    this.activeMemoryMb += memory;
    return Promise.resolve('ok');
  }

  private releaseSlot(memory: number): void {
    this.activeRuns = Math.max(0, this.activeRuns - 1);
    this.activeMemoryMb = Math.max(0, this.activeMemoryMb - memory);
    this.drainQueue();
  }

  private hasCapacity(memory: number): boolean {
    return this.activeRuns < MAX_CONCURRENT_RUNS && this.activeMemoryMb + memory <= MAX_ACTIVE_MEMORY_MB;
  }

  private drainQueue(): void {
    while (this.queue.length > 0) {
      const entry = this.queue[0];
      if (!entry) break;
      if (!this.hasCapacity(entry.memory)) break;
      this.queue.shift();
      clearTimeout(entry.timer);
      this.activeRuns += 1;
      this.activeMemoryMb += entry.memory;
      entry.resolve('ok');
    }
  }

  private async handleRpc(method: string, args: unknown[], state: IRunState): Promise<unknown> {
    const permissions = state.permissions;
    switch (method) {
      case 'getEntity': {
        requirePermission(permissions.entities.read, 'entities.read');
        const [deviceId, entityKey] = args;
        if (typeof deviceId !== 'string' || typeof entityKey !== 'string') {
          throw new TypeError('deviceId and entityKey are required');
        }
        return this.registry.getEntity(deviceId, entityKey);
      }
      case 'setEntity': {
        requirePermission(permissions.entities.write, 'entities.write');
        const [deviceId, entityKey, value] = args;
        if (typeof deviceId !== 'string' || typeof entityKey !== 'string') {
          throw new TypeError('deviceId and entityKey are required');
        }
        return this.actions.execute({
          requestId: `script-${Date.now()}-${Math.random().toString(36).slice(2)}`,
          deviceId,
          entityKey,
          value,
          source: 'script',
        });
      }
      case 'queryHistory': {
        requirePermission(permissions.history.read, 'history.read');
        if (!this.history) return [];
        const [query] = args;
        if (!query || typeof query !== 'object') throw new TypeError('History query is required');
        return this.history.query(query as never);
      }
      case 'devices': {
        requirePermission(permissions.entities.read, 'entities.read');
        return this.registry.snapshotView().devices.map(device => ({
          id: device.deviceId,
          name: device.name,
          ip: device.ip,
          online: device.online,
          source: device.source ?? null,
          lastSeen: device.lastSeen,
        }));
      }
      case 'entities': {
        requirePermission(permissions.entities.read, 'entities.read');
        const [deviceId] = args;
        if (deviceId !== undefined && deviceId !== null && typeof deviceId !== 'string') {
          throw new TypeError('deviceId must be a string');
        }
        const entities = this.registry.listEntities(typeof deviceId === 'string' ? deviceId : undefined);
        return entities.map(entity => this.entityView(entity));
      }
      case 'state': {
        requirePermission(permissions.entities.read, 'entities.read');
        if (this.stateStore) {
          try {
            return await this.stateStore.load();
          } catch {
            // Fall back to the live registry snapshot.
          }
        }
        return { devices: this.registry.snapshotView().devices };
      }
      case 'vars.get': {
        requirePermission(permissions.vars.read, 'vars.read');
        const name = validateVarName(args[0]);
        const values = await this.readVars(state.dataDirectory);
        return Object.prototype.hasOwnProperty.call(values, name) ? values[name] ?? null : null;
      }
      case 'vars.set': {
        requirePermission(permissions.vars.write, 'vars.write');
        const name = validateVarName(args[0]);
        const value = validateVarValue(args[1]);
        const values = await this.readVars(state.dataDirectory);
        values[name] = value;
        await this.writeVars(state.dataDirectory, values);
        return true;
      }
      case 'files.read':
        return this.handleFilesRead(args, state);
      case 'files.write':
        return this.handleFilesWrite(args, state);
      case 'files.list':
        return this.handleFilesList(state);
      case 'files.remove':
        return this.handleFilesRemove(args, state);
      case 'http.get':
      case 'http.post':
      case 'http.request':
        return this.handleHttp(method, args, state);
      case 'scripts.call':
        return this.callScript(args, state);
      default:
        throw new Error(`Unsupported script RPC: ${method}`);
    }
  }

  private entityView(entity: IEntity): Record<string, unknown> {
    return {
      id: entity.id,
      deviceId: entity.deviceId,
      key: entity.key,
      name: entity.name,
      type: entity.type,
      entityType: entity.entityType,
      available: entity.available,
      ...(entity.get
        ? {
            get: {
              ...(entity.get.value === undefined ? {} : { value: entity.get.value }),
              ...(entity.get.display === undefined ? {} : { display: entity.get.display }),
              status: entity.get.status,
              updatedAt: entity.get.updatedAt,
              lastChanged: entity.get.lastChanged,
            },
          }
        : {}),
      ...(entity.set
        ? {
            set: {
              status: entity.set.status,
              pending: entity.set.pending,
              ack: entity.set.ack,
              ...(entity.set.constraints === undefined ? {} : { constraints: entity.set.constraints }),
            },
          }
        : {}),
    };
  }

  private async readVars(dataDirectory: string | undefined): Promise<Record<string, unknown>> {
    if (!dataDirectory) {
      const values: Record<string, unknown> = {};
      for (const [key, value] of fallbackVars) values[key] = value;
      return values;
    }
    const file = path.join(dataDirectory, 'script-vars.json');
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    if (!text.trim()) return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Script vars store is corrupted');
    }
    if (!isRecord(parsed)) throw new Error('Script vars store is corrupted');
    return parsed;
  }

  private async writeVars(dataDirectory: string | undefined, values: Record<string, unknown>): Promise<void> {
    const serialized = JSON.stringify(values);
    if (serialized.length > MAX_VARS_BYTES) throw new Error('Script vars limit exceeded');
    if (Object.keys(values).length > MAX_VARS_COUNT) throw new Error('Script vars limit exceeded');
    if (!dataDirectory) {
      fallbackVars.clear();
      for (const [key, value] of Object.entries(values)) {
        if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
          fallbackVars.set(key, value);
        }
      }
      return;
    }
    await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
    const file = path.join(dataDirectory, 'script-vars.json');
    const temporary = `${file}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try {
      await writeFile(temporary, serialized, { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, file);
    } catch (error) {
      try {
        await unlink(temporary);
      } catch {
        // Temporary file may not exist.
      }
      throw error;
    }
  }

  private async ensureScriptFilesRoot(state: IRunState): Promise<string> {
    const base = state.dataDirectory ?? tmpdir();
    const safeName = state.name ? state.name.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 64) : '';
    const fallbackName = safeName && safeName !== '.' && safeName !== '..' ? safeName : 'adhoc';
    const label = state.scriptId !== undefined ? String(state.scriptId) : fallbackName;
    const filesDirectory = path.resolve(base, 'script-files');
    await mkdir(filesDirectory, { recursive: true, mode: 0o700 });
    const filesStat = await lstat(filesDirectory);
    if (filesStat.isSymbolicLink() || !filesStat.isDirectory()) throw new Error('Script files directory is invalid');
    const root = path.resolve(filesDirectory, label);
    await mkdir(root, { recursive: true, mode: 0o700 });
    const stat = await lstat(root);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error('Script files directory is invalid');
    return root;
  }

  private resolveScriptFile(root: string, name: unknown): { name: string; target: string } {
    const fileName = validateScriptFileName(name);
    const target = path.resolve(root, fileName);
    if (path.dirname(target) !== root) throw new Error('Invalid script file name');
    return { name: fileName, target };
  }

  private async statScriptFile(target: string): Promise<{ exists: boolean; size: number }> {
    try {
      const stat = await lstat(target);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Script file path is not a regular file');
      return { exists: true, size: stat.size };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, size: 0 };
      throw error;
    }
  }

  private async handleFilesRead(args: unknown[], state: IRunState): Promise<string> {
    requirePermission(state.permissions.files.read, 'files.read');
    const root = await this.ensureScriptFilesRoot(state);
    const { target } = this.resolveScriptFile(root, args[0]);
    const stat = await this.statScriptFile(target);
    if (!stat.exists) throw new Error('Script file not found');
    if (stat.size > MAX_FILE_BYTES) throw new Error('Script file exceeds 1 MB limit');
    return readFile(target, 'utf8');
  }

  private async handleFilesWrite(args: unknown[], state: IRunState): Promise<boolean> {
    requirePermission(state.permissions.files.write, 'files.write');
    const root = await this.ensureScriptFilesRoot(state);
    const { name, target } = this.resolveScriptFile(root, args[0]);
    const rawValue = args[1];
    let content: string;
    if (typeof rawValue === 'string') {
      content = rawValue;
    } else if (rawValue === undefined || rawValue === null) {
      content = rawValue === null ? 'null' : '';
    } else {
      try {
        const serialized = JSON.stringify(rawValue);
        if (serialized === undefined) throw new Error('not serializable');
        content = serialized;
      } catch {
        throw new Error('Script file content must be a string or JSON-serializable');
      }
    }
    const size = Buffer.byteLength(content, 'utf8');
    if (size > MAX_FILE_BYTES) throw new Error('Script file exceeds 1 MB limit');

    await this.statScriptFile(target);
    const entries = await readdir(root, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      if (entry.name === name) continue;
      const entryStat = await lstat(path.join(root, entry.name));
      if (entryStat.isSymbolicLink() || !entryStat.isFile()) continue;
      total += entryStat.size;
    }
    const quotaBytes = Math.max(0, state.permissions.files.quotaMb) * 1024 * 1024;
    if (total + size > quotaBytes) throw new Error('Script files quota exceeded');

    const temporary = path.join(root, `.tmp-${process.pid}-${randomBytes(8).toString('hex')}`);
    try {
      await writeFile(temporary, content, { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, target);
    } catch (error) {
      try {
        await unlink(temporary);
      } catch {
        // Temporary file may not exist.
      }
      throw error;
    }
    return true;
  }

  private async handleFilesList(state: IRunState): Promise<string[]> {
    requirePermission(state.permissions.files.read, 'files.read');
    const root = await this.ensureScriptFilesRoot(state);
    const entries = await readdir(root, { withFileTypes: true });
    return entries
      .filter(entry =>
        entry.isFile()
        && !entry.isSymbolicLink()
        && !entry.name.startsWith('.tmp-')
        && entry.name !== '.'
        && entry.name !== '..'
        && SCRIPT_FILE_NAME_PATTERN.test(entry.name),
      )
      .map(entry => entry.name)
      .sort();
  }

  private async handleFilesRemove(args: unknown[], state: IRunState): Promise<boolean> {
    requirePermission(state.permissions.files.write, 'files.write');
    const root = await this.ensureScriptFilesRoot(state);
    const { target } = this.resolveScriptFile(root, args[0]);
    const stat = await this.statScriptFile(target);
    if (!stat.exists) return false;
    try {
      await unlink(target);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  private assertHttpTarget(url: URL, permissions: IScriptPermissions): void {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('Only http and https URLs are allowed');
    }
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (hostname === METADATA_HOST) throw new Error('permission denied: http.host');
    if (!isHostAllowed(url, permissions.http.allow)) throw new Error('permission denied: http.host');
  }

  private async handleHttp(method: string, args: unknown[], state: IRunState): Promise<unknown> {
    const permissions = state.permissions;
    requirePermission(permissions.http.enabled, 'http.enabled');

    let rawUrl: unknown;
    let httpMethod = 'GET';
    let rawBody: unknown;
    let options: Record<string, unknown> = {};

    if (method === 'http.get') {
      rawUrl = args[0];
      httpMethod = 'GET';
      if (args[1] !== undefined && args[1] !== null) options = this.httpOptions(args[1]);
    } else if (method === 'http.post') {
      rawUrl = args[0];
      rawBody = args[1];
      httpMethod = 'POST';
      if (args[2] !== undefined && args[2] !== null) options = this.httpOptions(args[2]);
    } else {
      const first = args[0];
      if (typeof first === 'string') {
        rawUrl = first;
        if (args[1] !== undefined && args[1] !== null) options = this.httpOptions(args[1]);
      } else {
        options = this.httpOptions(first, true);
        rawUrl = options.url;
      }
      if (typeof options.method === 'string') httpMethod = options.method.toUpperCase();
      if ('body' in options) rawBody = options.body;
    }

    if (typeof httpMethod !== 'string' || !/^[A-Z]+$/.test(httpMethod)) throw new Error('Invalid HTTP method');
    if (!permissions.http.methods.includes(httpMethod)) throw new Error('permission denied: http.method');
    if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw new Error('HTTP URL is required');
    let url: URL;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new Error('Invalid HTTP URL');
    }
    this.assertHttpTarget(url, permissions);

    const headers: Record<string, string> = {};
    if (options.headers !== undefined && options.headers !== null) {
      if (!isRecord(options.headers)) throw new Error('HTTP headers must be an object');
      for (const [key, value] of Object.entries(options.headers)) {
        if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
          throw new Error('HTTP header values must be strings');
        }
        const headerName = key.trim().toLowerCase();
        if (!headerName || FORBIDDEN_REQUEST_HEADERS.has(headerName)) continue;
        headers[headerName] = String(value);
      }
    }

    let bodyText: string | undefined;
    if (rawBody !== undefined && rawBody !== null && httpMethod !== 'GET' && httpMethod !== 'HEAD') {
      if (typeof rawBody === 'string') {
        bodyText = rawBody;
      } else if (typeof rawBody === 'number' || typeof rawBody === 'boolean') {
        bodyText = String(rawBody);
      } else {
        try {
          const serialized = JSON.stringify(rawBody);
          if (serialized === undefined) throw new Error('not serializable');
          bodyText = serialized;
        } catch {
          throw new Error('HTTP body is not JSON-serializable');
        }
        if (!headers['content-type']) headers['content-type'] = 'application/json';
      }
      if (Buffer.byteLength(bodyText, 'utf8') > MAX_HTTP_BODY) throw new Error('HTTP request body exceeds 64 KB limit');
    }

    const timeoutMs = clampNumber(options.timeoutMs, DEFAULT_HTTP_TIMEOUT, 100, MAX_HTTP_TIMEOUT);
    let currentUrl = url;
    let currentMethod = httpMethod;
    let currentBody = bodyText;
    let currentHeaders = headers;
    let redirects = 0;

    for (;;) {
      this.assertHttpTarget(currentUrl, permissions);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let response: Response;
      try {
        const init: RequestInit = {
          method: currentMethod,
          headers: currentHeaders,
          redirect: 'manual',
          signal: controller.signal,
        };
        if (currentBody !== undefined) init.body = currentBody;
        response = await fetch(currentUrl, init);
      } catch (error) {
        clearTimeout(timer);
        const aborted = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
        return { ok: false, error: aborted ? 'Request timed out' : errorMessage(error) };
      }

      const location = response.headers.get('location');
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        clearTimeout(timer);
        try {
          await response.body?.cancel();
        } catch {
          // Body may already be empty.
        }
        redirects += 1;
        if (redirects > MAX_REDIRECTS) return { ok: false, error: 'Too many redirects' };
        let next: URL;
        try {
          next = new URL(location, currentUrl);
        } catch {
          return { ok: false, error: 'Invalid redirect URL' };
        }
        if (next.protocol !== 'http:' && next.protocol !== 'https:') {
          return { ok: false, error: 'Invalid redirect protocol' };
        }
        this.assertHttpTarget(next, permissions);
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && currentMethod === 'POST')) {
          currentMethod = 'GET';
          currentBody = undefined;
          currentHeaders = Object.fromEntries(
            Object.entries(currentHeaders).filter(([key]) => key !== 'content-type' && key !== 'content-length'),
          );
        }
        currentUrl = next;
        continue;
      }

      const headersView: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (SENSITIVE_RESPONSE_HEADERS.has(lower)) return;
        headersView[lower] = value;
      });

      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = response.body?.getReader();
      if (reader) {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            total += value.byteLength;
            if (total > MAX_HTTP_RESPONSE) {
              controller.abort();
              try {
                await reader.cancel();
              } catch {
                // Stream may already be closed.
              }
              clearTimeout(timer);
              return { ok: false, error: 'Response body exceeds 1 MB limit' };
            }
            chunks.push(value);
          }
        } catch (error) {
          clearTimeout(timer);
          const aborted = controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
          return { ok: false, error: aborted ? 'Request timed out' : errorMessage(error) };
        }
      }
      clearTimeout(timer);

      const text = Buffer.concat(chunks).toString('utf8');
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      let json: unknown;
      let hasJson = false;
      if (contentType.includes('json') || /^\s*[[{]/.test(text)) {
        try {
          json = JSON.parse(text);
          hasJson = true;
        } catch {
          // Non-JSON body; keep text only.
        }
      }
      return {
        ok: true,
        status: response.status,
        headers: headersView,
        text,
        ...(hasJson ? { json } : {}),
      };
    }
  }

  private httpOptions(value: unknown, requireUrl = false): Record<string, unknown> {
    if (!isRecord(value)) throw new Error('HTTP options must be an object');
    if (requireUrl && typeof value.url !== 'string') throw new Error('HTTP URL is required');
    return value;
  }

  private async callScript(args: unknown[], state: IRunState): Promise<unknown> {
    requirePermission(state.permissions.scripts.call, 'scripts.call');
    const targetName = typeof args[0] === 'string' ? args[0].trim() : '';
    if (!targetName) throw new TypeError('Script name is required');
    const allow = state.permissions.scripts.allow;
    if (!allow.includes('*') && !allow.includes(targetName)) {
      throw new Error('permission denied: scripts.allow');
    }
    if (state.callStack.includes(targetName)) {
      throw new Error(`Script call recursion detected: ${targetName}`);
    }
    if (state.depth >= MAX_CALL_DEPTH) throw new Error('Script call depth exceeded');
    const remaining = state.deadline - Date.now();
    if (remaining <= 0) {
      return { ok: false, error: { kind: 'timeout', message: 'Script call budget exhausted' }, logs: [], durationMs: 0 };
    }

    const callArgs = args.slice(1);
    let argsJson: string;
    try {
      const serialized = JSON.stringify(callArgs);
      if (serialized === undefined) throw new Error('not serializable');
      argsJson = serialized;
    } catch {
      throw new Error('Script call arguments must be JSON-serializable');
    }
    if (argsJson.length > MAX_CALL_ARG_BYTES) throw new Error('Script call arguments are too large');
    const parsedArgs = JSON.parse(argsJson) as unknown[];

    if (!this.scripts) {
      return { ok: false, error: { kind: 'runtime', message: 'Script store is unavailable' }, logs: [], durationMs: 0 };
    }
    let target: IScriptRecord | null;
    try {
      target = await this.scripts.getByName(targetName);
    } catch (error) {
      return { ok: false, error: { kind: 'runtime', message: errorMessage(error) }, logs: [], durationMs: 0 };
    }
    if (!target) {
      return { ok: false, error: { kind: 'runtime', message: `Script not found: ${targetName}` }, logs: [], durationMs: 0 };
    }
    if (target.enabled === false) {
      return { ok: false, error: { kind: 'runtime', message: `Script is disabled: ${targetName}` }, logs: [], durationMs: 0 };
    }

    const targetPermissions = intersectPermissions(state.permissions, normalizePermissions(target.permissions));
    const targetTimeout = Math.min(
      clampNumber(target.timeoutMs, DEFAULT_TIMEOUT, MIN_TIMEOUT, MAX_TIMEOUT),
      Math.max(MIN_TIMEOUT, remaining),
    );
    const targetMemory = clampNumber(target.memoryMb, DEFAULT_MEMORY, MIN_MEMORY, MAX_MEMORY);
    const result = await this.run({
      code: target.code,
      scriptId: target.id,
      name: target.name,
      permissions: targetPermissions,
      timeoutMs: targetTimeout,
      memoryMb: targetMemory,
      ...(state.dataDirectory ? { dataDirectory: state.dataDirectory } : {}),
      callStack: [...state.callStack],
      depth: state.depth + 1,
      args: parsedArgs,
    });
    if (result.ok) {
      return { ok: true, result: result.output === undefined ? null : result.output, logs: result.logs, durationMs: result.durationMs };
    }
    return {
      ok: false,
      error: result.error ?? { kind: 'runtime', message: 'Script failed' },
      logs: result.logs,
      durationMs: result.durationMs,
    };
  }

  private error(started: number, logs: Array<{ level: string; message: string }>, message: string, kind: TScriptErrorKind): IScriptRunResult {
    return { ok: false, durationMs: Date.now() - started, logs, error: { message, kind } };
  }
}
