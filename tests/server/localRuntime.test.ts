import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  LocalVoiceError,
  createLocalVoiceRuntime,
  type ILocalVoiceRuntimeOptions,
} from '@server/modules/voice/localRuntime.ts';
import type {
  IPiperPhonemizeManager,
  IPiperPhonemizeStatus,
} from '@server/modules/voice/piperPhonemize.ts';
import type { IVoicePaths } from '@server/modules/voice/voicePaths.ts';

const FAKE_WORKER_SOURCE = `
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');

const fail = (id, message, code, status) => {
  parentPort.postMessage({ id, ok: false, error: { message, code, status } });
};

parentPort.on('message', message => {
  const { id, type, payload } = message;
  if (!payload || typeof payload !== 'object') {
    fail(id, 'payload is missing', 'bad_request', 400);
    return;
  }
  if (type === 'transcribe') {
    if (payload.model === 'fail') {
      fail(id, 'asr boom', 'model_missing', 404);
      return;
    }
    if (payload.model === 'hang') return;
    if (payload.model === 'exit') {
      process.exit(3);
      return;
    }
    if (payload.model === 'crash') {
      throw new Error('worker crash');
    }
    const bytes = payload.pcm && (payload.pcm.byteLength ?? payload.pcm.length) || 0;
    parentPort.postMessage({
      id,
      ok: true,
      result: { text: '  ' + payload.model + '|' + payload.language + '|' + payload.sampleRate + '|' + bytes + '  ' },
    });
    return;
  }
  if (type === 'synthesize') {
    if (payload.model === 'component') {
      const flag = path.join(workerData.componentsDir, 'piper-installed.flag');
      if (!fs.existsSync(flag)) {
        fail(id, 'piper-phonemize component is not installed', 'component_missing', 503);
        return;
      }
    }
    if (payload.model === 'fail-synth') {
      fail(id, 'tts boom', 'model_missing', 404);
      return;
    }
    if (payload.model === 'invalid-result') {
      parentPort.postMessage({ id, ok: true, result: 'not an object' });
      return;
    }
    if (payload.model === 'bad-rate') {
      parentPort.postMessage({ id, ok: true, result: { pcm: Buffer.from([1, 0]), sampleRate: 0 } });
      return;
    }
    parentPort.postMessage({
      id,
      ok: true,
      result: { pcm: Buffer.from([1, 0, 2, 0]), sampleRate: 24000, text: payload.text, voice: payload.voice, speed: payload.speed },
    });
    return;
  }
  if (type === 'health') {
    if (payload.model === 'health-fail') {
      fail(id, 'health boom', 'worker_failed', 500);
      return;
    }
    parentPort.postMessage({
      id,
      ok: true,
      result: {
        ok: true,
        sherpa: true,
        piperComponent: false,
        platform: 'linux-x64',
        gigaedge: true,
        modelsDir: workerData.modelsDir,
        piperModels: ['dmitri', '', 42],
        asrModels: ['small', null],
        modelInstalled: true,
        message: 'ready',
        extra: 'ignored',
      },
    });
    return;
  }
  fail(id, 'unknown request', 'bad_request', 400);
});
`;

interface IEnv {
  root: string;
  paths: IVoicePaths;
  workerPath: string;
  flagPath: string;
  cleanup: () => void;
}

const createEnv = (): IEnv => {
  const root = mkdtempSync(path.join(tmpdir(), 'vuesp-voice-runtime-'));
  const paths: IVoicePaths = {
    modelsDir: path.join(root, 'models'),
    keshaEngine: path.join(root, 'kesha', 'kesha-engine'),
    keshaCache: path.join(root, 'kesha-cache'),
    stateDir: path.join(root, 'state'),
    componentsDir: path.join(root, 'components'),
  };
  mkdirSync(paths.componentsDir, { recursive: true });
  const workerPath = path.join(root, 'fake-worker.cjs');
  writeFileSync(workerPath, FAKE_WORKER_SOURCE, 'utf8');
  return {
    root,
    paths,
    workerPath,
    flagPath: path.join(paths.componentsDir, 'piper-installed.flag'),
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
};

const createFakePiper = (
  options: { flagPath: string; failWith?: Error; onInstall?: () => void } = { flagPath: '' },
): IPiperPhonemizeManager & { calls: number } => {
  const manager = {
    calls: 0,
    getStatus(): IPiperPhonemizeStatus {
      return {
        installed: existsSync(options.flagPath),
        supported: true,
        version: '1.6.1',
        platform: 'linux-x64',
        license: 'GPL-3.0-or-later',
      };
    },
    async ensureInstalled(): Promise<IPiperPhonemizeStatus> {
      manager.calls += 1;
      options.onInstall?.();
      if (options.failWith) throw options.failWith;
      writeFileSync(options.flagPath, 'ok', 'utf8');
      return manager.getStatus();
    },
  };
  return manager;
};

const createRuntime = (env: IEnv, options: Partial<ILocalVoiceRuntimeOptions> = {}) =>
  createLocalVoiceRuntime({
    paths: env.paths,
    workerPath: env.workerPath,
    piperPhonemize: createFakePiper({ flagPath: env.flagPath }),
    ...options,
  });

const isLocalVoiceError = (
  expected: { code?: string; status?: number; message?: RegExp | string },
) => (error: unknown): boolean => {
  assert.ok(error instanceof LocalVoiceError, `expected LocalVoiceError, got ${String(error)}`);
  if (expected.code !== undefined) assert.equal(error.code, expected.code);
  if (expected.status !== undefined) assert.equal(error.status, expected.status);
  if (expected.message instanceof RegExp) {
    assert.match(error.message, expected.message);
  } else if (expected.message !== undefined) {
    assert.equal(error.message, expected.message);
  }
  return true;
};

test('local runtime maps transcribe, synthesize and health worker responses', async () => {
  const env = createEnv();
  const runtime = createRuntime(env, { healthTimeoutMs: 2_000, timeoutMs: 2_000 });
  try {
    const pcm = Buffer.from([1, 0, 2, 0]);
    const text = await runtime.transcribe(pcm, 16_000, 'ru', 'asr-model');
    assert.equal(text, 'asr-model|ru|16000|4');

    const synth = await runtime.synthesize('Привет', 'tts-model', 'dmitri', 1.1);
    assert.equal(synth.sampleRate, 24_000);
    assert.ok(Buffer.isBuffer(synth.pcm));
    assert.deepEqual([...synth.pcm], [1, 0, 2, 0]);

    await assert.rejects(
      runtime.synthesize('Привет', 'invalid-result', 'dmitri', 1),
      isLocalVoiceError({ code: 'worker_failed', message: /invalid synthesis result/i }),
    );
    const badRate = await runtime.synthesize('Привет', 'bad-rate', 'dmitri', 1);
    assert.equal(badRate.sampleRate, 22_050);
    assert.deepEqual([...badRate.pcm], [1, 0]);

    const health = await runtime.health({ kind: 'tts', model: 'tts-model' });
    assert.deepEqual(health, {
      ok: true,
      sherpa: true,
      piperComponent: false,
      platform: 'linux-x64',
      gigaedge: true,
      modelsDir: env.paths.modelsDir,
      piperModels: ['dmitri', ''],
      asrModels: ['small'],
      modelInstalled: true,
      message: 'ready',
    });
    assert.equal('extra' in health, false);

    await assert.rejects(
      runtime.health({ kind: 'asr', model: 'health-fail' }),
      isLocalVoiceError({ code: 'worker_failed', status: 500, message: 'health boom' }),
    );
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime rejects worker errors with code and status', async () => {
  const env = createEnv();
  const runtime = createRuntime(env);
  try {
    const pcm = Buffer.from([1, 0]);
    await assert.rejects(
      runtime.transcribe(pcm, 16_000, 'ru', 'fail'),
      isLocalVoiceError({ code: 'model_missing', status: 404, message: 'asr boom' }),
    );
    await assert.rejects(
      runtime.synthesize('text', 'fail-synth', 'dmitri', 1),
      isLocalVoiceError({ code: 'model_missing', status: 404, message: 'tts boom' }),
    );
    // The worker stays usable after a request-level error.
    assert.equal(await runtime.transcribe(pcm, 16_000, 'ru', 'ok'), 'ok|ru|16000|2');
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime times out hanging requests with status 504 and stays usable', async () => {
  const env = createEnv();
  const runtime = createRuntime(env, { timeoutMs: 300, healthTimeoutMs: 300 });
  try {
    const started = Date.now();
    await assert.rejects(
      runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'hang'),
      isLocalVoiceError({ code: 'timeout', status: 504, message: /timed out after 300ms/ }),
    );
    assert.ok(Date.now() - started < 2_000);
    assert.equal(
      await runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'ok'),
      'ok|ru|16000|2',
    );
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime supports AbortSignal cancellation before and during a request', async () => {
  const env = createEnv();
  const runtime = createRuntime(env, { timeoutMs: 5_000, healthTimeoutMs: 5_000 });
  try {
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(
      runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'ok', aborted.signal),
      isLocalVoiceError({ code: 'cancelled' }),
    );

    const controller = new AbortController();
    const started = Date.now();
    const hanging = runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'hang', controller.signal);
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(hanging, isLocalVoiceError({ code: 'cancelled' }));
    assert.ok(Date.now() - started < 2_000);

    assert.equal(
      await runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'ok'),
      'ok|ru|16000|2',
    );
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime rejects pending requests when the worker exits and recreates it next time', async () => {
  const env = createEnv();
  const runtime = createRuntime(env, { timeoutMs: 5_000, healthTimeoutMs: 5_000 });
  try {
    await assert.rejects(
      runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'exit'),
      isLocalVoiceError({ code: 'worker_failed', message: /exited with code 3/i }),
    );
    assert.equal(
      await runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'ok'),
      'ok|ru|16000|2',
    );

    await assert.rejects(
      runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'crash'),
      isLocalVoiceError({ code: 'worker_failed', message: /worker crash/ }),
    );
    assert.equal(
      await runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'ok'),
      'ok|ru|16000|2',
    );
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime shutdown rejects pending requests and can start a new worker afterwards', async () => {
  const env = createEnv();
  const runtime = createRuntime(env, { timeoutMs: 5_000, healthTimeoutMs: 5_000 });
  try {
    const pending = assert.rejects(
      runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'hang'),
      isLocalVoiceError({ code: 'worker_stopped', message: 'Local voice worker was stopped' }),
    );
    await new Promise(resolve => setTimeout(resolve, 30));
    await runtime.shutdown();
    await pending;
    await runtime.shutdown();
    assert.equal(
      await runtime.transcribe(Buffer.from([1, 0]), 16_000, 'ru', 'ok'),
      'ok|ru|16000|2',
    );
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime auto-installs piper-phonemize on component_missing and retries once', async () => {
  const env = createEnv();
  const piper = createFakePiper({ flagPath: env.flagPath });
  const runtime = createRuntime(env, { piperPhonemize: piper });
  try {
    assert.equal(piper.calls, 0);
    const result = await runtime.synthesize('Привет', 'component', 'dmitri', 1);
    assert.deepEqual([...result.pcm], [1, 0, 2, 0]);
    assert.equal(piper.calls, 1);
    assert.equal(existsSync(env.flagPath), true);

    const second = await runtime.synthesize('Ещё', 'component', 'dmitri', 1);
    assert.deepEqual([...second.pcm], [1, 0, 2, 0]);
    assert.equal(piper.calls, 1);
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime returns component_install_failed when piper-phonemize installation fails', async () => {
  const env = createEnv();
  const piper = createFakePiper({ flagPath: env.flagPath, failWith: new Error('offline') });
  const runtime = createRuntime(env, { piperPhonemize: piper });
  try {
    await assert.rejects(
      runtime.synthesize('Привет', 'component', 'dmitri', 1),
      isLocalVoiceError({
        code: 'component_install_failed',
        status: 502,
        message: /Failed to install piper-phonemize component: offline/,
      }),
    );
    assert.equal(piper.calls, 1);
    assert.equal(existsSync(env.flagPath), false);
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});

test('local runtime cancels synthesis if aborted while piper-phonemize is installing', async () => {
  const env = createEnv();
  const controller = new AbortController();
  const piper = createFakePiper({
    flagPath: env.flagPath,
    onInstall: () => controller.abort(),
  });
  const runtime = createRuntime(env, { piperPhonemize: piper });
  try {
    await assert.rejects(
      runtime.synthesize('Привет', 'component', 'dmitri', 1, controller.signal),
      isLocalVoiceError({ code: 'cancelled' }),
    );
    assert.equal(piper.calls, 1);
  } finally {
    await runtime.shutdown();
    env.cleanup();
  }
});
