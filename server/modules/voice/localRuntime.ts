import path from 'node:path';
import { Worker } from 'node:worker_threads';

import { getPiperPhonemizeManager, type IPiperPhonemizeManager } from './piperPhonemize.ts';
import { resolveVoicePaths, type IVoicePaths } from './voicePaths.ts';

export interface ILocalVoiceHealthPayload {
  kind?: 'asr' | 'tts';
  model?: string;
  voice?: string;
}

export interface ILocalVoiceHealth {
  ok: boolean;
  sherpa: boolean;
  piperComponent: boolean;
  platform?: string;
  gigaedge?: boolean;
  modelsDir?: string;
  piperModels?: string[];
  asrModels?: string[];
  modelInstalled?: boolean;
  message?: string;
}

export interface ILocalVoiceSynthesizeResult {
  pcm: Buffer;
  sampleRate: number;
}

export interface ILocalVoiceRuntime {
  transcribe(
    pcm: Buffer,
    sampleRate: number,
    language: string,
    model: string,
    signal?: AbortSignal,
  ): Promise<string>;
  synthesize(
    text: string,
    model: string,
    voice: string,
    speed: number,
    signal?: AbortSignal,
  ): Promise<ILocalVoiceSynthesizeResult>;
  health(payload?: ILocalVoiceHealthPayload, signal?: AbortSignal): Promise<ILocalVoiceHealth>;
  shutdown(): Promise<void>;
}

export interface ILocalVoiceRuntimeOptions {
  dataDirectory?: string;
  paths?: IVoicePaths;
  piperPhonemize?: IPiperPhonemizeManager;
  workerPath?: string;
  timeoutMs?: number;
  healthTimeoutMs?: number;
}

export class LocalVoiceError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(message: string, code?: string, status?: number) {
    super(message);
    this.name = 'LocalVoiceError';
    if (code) this.code = code;
    if (status) this.status = status;
  }
}

interface IWorkerErrorPayload {
  message?: unknown;
  code?: unknown;
  status?: unknown;
}

interface IWorkerResponse {
  id?: unknown;
  ok?: unknown;
  result?: unknown;
  error?: IWorkerErrorPayload;
}

interface IPendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const HEALTH_TIMEOUT_MS = 10_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const toBuffer = (value: unknown): Buffer => {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }
  return Buffer.alloc(0);
};

export const createLocalVoiceRuntime = (options: ILocalVoiceRuntimeOptions = {}): ILocalVoiceRuntime => {
  const paths = options.paths ?? resolveVoicePaths({
    ...(options.dataDirectory ? { dataDirectory: options.dataDirectory } : {}),
  });
  const workerPath = options.workerPath ?? process.env.VUESP_VOICE_WORKER ?? path.join(__dirname, 'voice-worker.cjs');
  const piperPhonemize = options.piperPhonemize ?? getPiperPhonemizeManager({ paths });
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const healthTimeoutMs = options.healthTimeoutMs ?? HEALTH_TIMEOUT_MS;

  let worker: Worker | null = null;
  let requestSequence = 0;
  const pending = new Map<number, IPendingRequest>();

  const rejectAllPending = (error: Error): void => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.cleanup();
      entry.reject(error);
    }
    pending.clear();
  };

  const handleWorkerFailure = (current: Worker, error: Error): void => {
    if (worker !== current) return;
    worker = null;
    rejectAllPending(new LocalVoiceError(error.message, 'worker_failed'));
  };

  const onMessage = (current: Worker, raw: unknown): void => {
    if (!isRecord(raw)) return;
    const message = raw as IWorkerResponse;
    if (typeof message.id !== 'number') return;
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    clearTimeout(entry.timer);
    entry.cleanup();
    if (message.ok === true) {
      entry.resolve(message.result);
      if (pending.size === 0) current.unref();
      return;
    }
    const errorPayload = isRecord(message.error) ? message.error : {};
    const text = typeof errorPayload.message === 'string' && errorPayload.message
      ? errorPayload.message
      : 'Local voice worker request failed';
    const code = typeof errorPayload.code === 'string' ? errorPayload.code : undefined;
    const status = typeof errorPayload.status === 'number' ? errorPayload.status : undefined;
    entry.reject(new LocalVoiceError(text, code, status));
    if (pending.size === 0) current.unref();
  };

  const ensureWorker = (): Worker => {
    if (worker) return worker;
    const created = new Worker(workerPath, {
      workerData: {
        modelsDir: paths.modelsDir,
        componentsDir: paths.componentsDir,
        keshaEngine: paths.keshaEngine,
        keshaCache: paths.keshaCache,
      },
    });
    created.on('message', (raw: unknown) => onMessage(created, raw));
    created.on('error', error => handleWorkerFailure(created, error));
    created.on('exit', code => {
      if (worker !== created) return;
      handleWorkerFailure(created, new Error(`Local voice worker exited with code ${code}`));
    });
    created.unref();
    worker = created;
    return created;
  };

  const request = <T>(
    type: 'transcribe' | 'synthesize' | 'health',
    payload: unknown,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<T> => {
    if (signal?.aborted) {
      return Promise.reject(new LocalVoiceError('Local voice request cancelled', 'cancelled'));
    }
    const current = ensureWorker();
    current.ref();
    requestSequence += 1;
    const id = requestSequence;
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const cleanup = (): void => {
        signal?.removeEventListener('abort', onAbort);
      };
      const finishReject = (error: Error): void => {
        if (settled) return;
        settled = true;
        pending.delete(id);
        clearTimeout(timer);
        cleanup();
        reject(error);
      };
      const onAbort = (): void => {
        finishReject(new LocalVoiceError('Local voice request cancelled', 'cancelled'));
        if (pending.size === 0 && worker) worker.unref();
      };
      const timer = setTimeout(() => {
        finishReject(new LocalVoiceError(`Local voice request timed out after ${timeout}ms`, 'timeout', 504));
        if (pending.size === 0 && worker) worker.unref();
      }, timeout);
      timer.unref?.();
      pending.set(id, {
        resolve: value => {
          if (settled) return;
          settled = true;
          resolve(value as T);
        },
        reject: finishReject,
        timer,
        cleanup,
      });
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
      try {
        current.postMessage({ id, type, payload });
      } catch (error) {
        finishReject(new LocalVoiceError(`Failed to send local voice request: ${errorMessage(error)}`, 'worker_failed'));
        if (pending.size === 0 && worker) worker.unref();
      }
    });
  };

  const transcribe: ILocalVoiceRuntime['transcribe'] = async (pcm, sampleRate, language, model, signal) => {
    const result = await request<unknown>(
      'transcribe',
      {
        pcm: new Uint8Array(pcm),
        sampleRate,
        language,
        model,
      },
      timeoutMs,
      signal,
    );
    return isRecord(result) && typeof result.text === 'string' ? result.text.trim() : '';
  };

  const synthesize: ILocalVoiceRuntime['synthesize'] = async (text, model, voice, speed, signal) => {
    const invoke = async (): Promise<ILocalVoiceSynthesizeResult> => {
      const result = await request<unknown>(
        'synthesize',
        { text, model, voice, speed },
        timeoutMs,
        signal,
      );
      if (!isRecord(result)) {
        throw new LocalVoiceError('Local voice worker returned an invalid synthesis result', 'worker_failed');
      }
      const sampleRate = Number(result.sampleRate);
      return {
        pcm: toBuffer(result.pcm),
        sampleRate: Number.isFinite(sampleRate) && sampleRate > 0 ? Math.round(sampleRate) : 22_050,
      };
    };
    try {
      return await invoke();
    } catch (error) {
      if (!(error instanceof LocalVoiceError) || error.code !== 'component_missing') throw error;
      try {
        await piperPhonemize.ensureInstalled();
      } catch (installError) {
        throw new LocalVoiceError(
          `Failed to install piper-phonemize component: ${errorMessage(installError)}`,
          'component_install_failed',
          installError instanceof LocalVoiceError ? installError.status : 502,
        );
      }
      if (signal?.aborted) {
        throw new LocalVoiceError('Local voice request cancelled', 'cancelled');
      }
      return invoke();
    }
  };

  const health: ILocalVoiceRuntime['health'] = async (payload = {}, signal) => {
    const result = await request<unknown>('health', payload, healthTimeoutMs, signal);
    if (!isRecord(result)) {
      return { ok: false, sherpa: false, piperComponent: false, message: 'Invalid health response' };
    }
    return {
      ok: result.ok === true,
      sherpa: result.sherpa === true,
      piperComponent: result.piperComponent === true,
      ...(typeof result.platform === 'string' ? { platform: result.platform } : {}),
      ...(typeof result.gigaedge === 'boolean' ? { gigaedge: result.gigaedge } : {}),
      ...(typeof result.modelsDir === 'string' ? { modelsDir: result.modelsDir } : {}),
      ...(Array.isArray(result.piperModels)
        ? { piperModels: result.piperModels.filter((item): item is string => typeof item === 'string') }
        : {}),
      ...(Array.isArray(result.asrModels)
        ? { asrModels: result.asrModels.filter((item): item is string => typeof item === 'string') }
        : {}),
      ...(typeof result.modelInstalled === 'boolean' ? { modelInstalled: result.modelInstalled } : {}),
      ...(typeof result.message === 'string' ? { message: result.message } : {}),
    };
  };

  const shutdown = async (): Promise<void> => {
    const current = worker;
    worker = null;
    rejectAllPending(new LocalVoiceError('Local voice worker was stopped', 'worker_stopped'));
    if (!current) return;
    try {
      await current.terminate();
    } catch {
      // Terminating an already stopped worker is harmless.
    }
  };

  return { transcribe, synthesize, health, shutdown };
};

const sharedRuntimes = new Map<string, ILocalVoiceRuntime>();

export const getLocalVoiceRuntime = (
  options: Pick<ILocalVoiceRuntimeOptions, 'dataDirectory' | 'paths'> = {},
): ILocalVoiceRuntime => {
  const paths = options.paths ?? resolveVoicePaths({
    ...(options.dataDirectory ? { dataDirectory: options.dataDirectory } : {}),
  });
  const key = `${paths.modelsDir}|${paths.componentsDir}|${paths.keshaEngine}|${paths.keshaCache}`;
  const existing = sharedRuntimes.get(key);
  if (existing) return existing;
  const base = createLocalVoiceRuntime({ paths });
  const shared: ILocalVoiceRuntime = {
    transcribe: base.transcribe,
    synthesize: base.synthesize,
    health: base.health,
    shutdown: async () => {
      try {
        await base.shutdown();
      } finally {
        if (sharedRuntimes.get(key) === shared) sharedRuntimes.delete(key);
      }
    },
  };
  sharedRuntimes.set(key, shared);
  return shared;
};
