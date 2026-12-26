import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import { test } from 'node:test';
import WebSocket, { type RawData } from 'ws';

import type { ActionService, IActionRequest } from '@core/application/actionService.ts';
import type { IEntity, ObjectRegistry } from '@core/application/objectRegistry.ts';
import { createVoiceDeps } from '@server/modules/voice/routes.ts';
import type { IMcpDeps } from '@server/modules/voice/mcp.ts';
import type {
  IAsrProvider,
  IProviderHealth,
  ILlmProvider,
  ILlmResponse,
  ITtsProvider,
  ITtsResult,
  ITurnCheckResult,
  IVoiceProviders,
  TVoiceProvidersFactory,
} from '@server/modules/voice/providers.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';
import { attachVoiceWebSocket, type IVoiceWebSocketVoiceOptions } from '@server/modules/voice/wsProxy.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

interface IFrame {
  binary: boolean;
  data: Buffer;
  json?: Record<string, unknown>;
}

const toBuffer = (data: RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(new Uint8Array(data));
};

const waitFor = async (check: () => boolean, label: string, ms = 5_000): Promise<void> => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${label}`);
};

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const pcmChunk = (amplitude: number, ms: number, sampleRate = 16_000): Buffer => {
  const samples = Math.max(1, Math.round((ms / 1000) * sampleRate));
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer;
};

const fakeHealth = async (): Promise<IProviderHealth> => ({ ok: true });

interface ITestProviders {
  asr?: IAsrProvider;
  tts?: ITtsProvider;
  llm?: ILlmProvider;
}

const createProviders = ({ asr, tts, llm }: ITestProviders = {}) => {
  const defaultPcm = Buffer.alloc(4_000, 0x11);
  const resolvedAsr = asr ?? {
    transcribe: async () => 'Включи свет',
    health: fakeHealth,
  };
  const resolvedTts = tts ?? {
    synthesize: async () => ({ sampleRate: 16_000, pcm: defaultPcm }),
    health: fakeHealth,
  };
  const resolvedLlm = llm ?? {
    chat: async (): Promise<ILlmResponse> => ({ content: 'Свет включён', toolCalls: [] }),
    health: fakeHealth,
  };
  const factory: TVoiceProvidersFactory = () => ({
    asr: resolvedAsr,
    tts: resolvedTts,
    llm: resolvedLlm,
    health: async () => ({
      asr: { ok: true },
      tts: { ok: true },
      llm: { ok: true },
    }),
  } satisfies IVoiceProviders);
  return { factory, defaultPcm };
};

const createSettings = () => {
  const settings = createVoiceSettings();
  settings.save({
    vad: { silenceMs: 200, maxUtteranceMs: 2000 },
    tts: { sampleRate: 16_000 },
  });
  return settings;
};

const TEST_HELLO = {
  type: 'hello',
  protocol: 2,
  deviceId: 'test-device',
  deviceKind: 'web',
  model: 'vuesp-hub-test',
  name: 'Test Web',
  capabilities: {
    audio: {
      input: { format: 'pcm16', sampleRate: 16_000 },
      output: { format: 'pcm16', sampleRates: [16_000] },
    },
    tts: { local: false },
    display: { text: true },
    transport: 'web',
  },
};

const createFakeDeps = (): IMcpDeps => ({
  loadEntities: async () => [],
  execute: async () => ({ status: 'accepted', pending: false }),
});

const startProxy = async (voice?: IVoiceWebSocketVoiceOptions) => {
  const httpServer: HttpServer = createServer();
  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(0, '127.0.0.1', resolve);
  });
  const address = httpServer.address();
  if (!address || typeof address === 'string') throw new Error('Proxy failed to bind');
  const proxy = attachVoiceWebSocket(httpServer, voice ? { voice } : {});
  return {
    url: `ws://127.0.0.1:${address.port}/ws/voice`,
    close: () => new Promise<void>(resolve => {
      proxy.close();
      httpServer.closeAllConnections?.();
      httpServer.close(() => resolve());
    }),
  };
};

const connectClient = async (url: string, hello: Record<string, unknown> = TEST_HELLO) => {
  const client = new WebSocket(url);
  client.on('error', () => {});
  const frames: IFrame[] = [];
  client.on('message', (data, isBinary) => {
    const buffer = toBuffer(data);
    if (isBinary) {
      frames.push({ binary: true, data: buffer });
      return;
    }
    const text = buffer.toString('utf8');
    let json: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
        json = parsed as Record<string, unknown>;
      }
    } catch {
      // Keep the raw text frame for debugging via data.
    }
    frames.push({ binary: false, data: buffer, ...(json ? { json } : {}) });
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Client open timed out')), 5_000);
    client.once('open', () => {
      client.send(JSON.stringify(hello));
      clearTimeout(timer);
      resolve();
    });
  });
  const jsonFrames = (type?: string): Array<Record<string, unknown>> =>
    frames
      .filter(frame => !frame.binary && frame.json)
      .map(frame => frame.json!)
      .filter(frame => type === undefined || frame.type === type);
  return { client, frames, jsonFrames };
};

test('orchestrator sends ready with cancel support and listening on activate', async () => {
  const settings = createSettings();
  const { factory } = createProviders();
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    const ready = jsonFrames('ready')[0]!;
    assert.equal(ready.type, 'ready');
    assert.equal(ready.protocol, 2);
    assert.equal(ready.cancel, true);
    assert.equal(typeof ready.sessionId, 'string');
    assert.equal(ready.endpointId, 'web:test-device');
    assert.deepEqual(ready.profile, {
      id: 'default',
      name: 'Default',
      ttsOutput: 'hub',
      tts: {
        provider: 'sherpa',
        model: 'vits-piper-ru_RU-dmitri-medium',
        voice: 'dmitri',
        sampleRate: 16_000,
      },
    });
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator runs ASR, LLM and TTS for a spoken utterance', async () => {
  const settings = createSettings();
  const ttsPcm = Buffer.alloc(6_000, 0x22);
  const { factory } = createProviders({
    asr: { transcribe: async pcm => {
      assert.ok(pcm.length >= 3_200);
      return 'Включи свет';
    } },
    tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: ttsPcm }) },
    llm: { chat: async () => ({ content: 'Готово, включил свет', toolCalls: [] }) },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');

    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });

    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame');
    const request = jsonFrames('request')[0]!;
    const answer = jsonFrames('answer')[0]!;
    const ttsStart = jsonFrames('tts_start')[0]!;
    const ttsEnd = jsonFrames('tts_end')[0]!;
    assert.equal(request.type, 'request');
    assert.equal(request.text, 'Включи свет');
    assert.equal(typeof request.turnId, 'string');
    assert.equal(answer.type, 'answer');
    assert.equal(answer.text, 'Готово, включил свет');
    assert.equal(answer.tts, 'hub');
    assert.equal(answer.turnId, request.turnId);
    assert.equal(ttsStart.type, 'tts_start');
    assert.equal(ttsStart.sampleRate, 16_000);
    assert.equal(ttsStart.turnId, request.turnId);
    assert.equal(ttsEnd.type, 'tts_end');
    assert.equal(ttsEnd.turnId, request.turnId);

    const audioFrames = frames.filter(frame => frame.binary);
    assert.ok(audioFrames.length >= 1);
    assert.deepEqual(Buffer.concat(audioFrames.map(frame => frame.data)), ttsPcm);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator synthesizes all fragments before streaming audio', async () => {
  const settings = createSettings();
  const fragment1 = Buffer.alloc(400, 0x11);
  const fragment2 = Buffer.alloc(600, 0x22);
  const events: string[] = [];
  const texts: string[] = [];
  const { factory } = createProviders({
    llm: {
      chat: async () => ({
        content: 'Первое предложение. Второе предложение.',
        toolCalls: [],
      }),
    },
    tts: {
      synthesize: async text => {
        const index = texts.length;
        texts.push(text);
        events.push(`synth:start:${index + 1}`);
        if (index === 1) await delay(50);
        events.push(`synth:end:${index + 1}`);
        return { sampleRate: 16_000, pcm: index === 0 ? fragment1 : fragment2 };
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  client.on('message', (data, isBinary) => {
    if (isBinary) {
      events.push('client:audio');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(toBuffer(data).toString('utf8'));
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const type = (parsed as { type?: unknown }).type;
    if (type === 'tts_start') events.push('client:tts_start');
  });
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame');

    assert.deepEqual(texts, ['Первое предложение.', 'Второе предложение.']);
    const secondSynthesizedAt = events.indexOf('synth:end:2');
    const ttsStartAt = events.indexOf('client:tts_start');
    const firstAudioAt = events.indexOf('client:audio');
    assert.ok(secondSynthesizedAt >= 0, 'second fragment synthesized');
    assert.ok(ttsStartAt >= 0, 'tts_start received');
    assert.ok(firstAudioAt >= 0, 'audio received');
    assert.ok(
      secondSynthesizedAt < ttsStartAt,
      `both fragments synthesized before tts_start: ${events.join(',')}`,
    );
    assert.ok(
      secondSynthesizedAt < firstAudioAt,
      `both fragments synthesized before audio: ${events.join(',')}`,
    );

    const ttsStartFrames = jsonFrames('tts_start');
    const ttsEndFrames = jsonFrames('tts_end');
    assert.equal(ttsStartFrames.length, 1);
    assert.equal(ttsStartFrames[0]?.sampleRate, 16_000);
    assert.equal(ttsEndFrames.length, 1);

    const audioFrames = frames.filter(frame => frame.binary);
    assert.ok(audioFrames.length >= 1);
    assert.deepEqual(
      Buffer.concat(audioFrames.map(frame => frame.data)),
      Buffer.concat([fragment1, fragment2]),
    );
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('cancel while a later fragment is synthesizing sends no tts_start or audio', async () => {
  const settings = createSettings();
  const fragment1 = Buffer.alloc(400, 0x11);
  let synthCalls = 0;
  const { factory } = createProviders({
    llm: {
      chat: async () => ({
        content: 'Первое предложение. Второе предложение.',
        toolCalls: [],
      }),
    },
    tts: {
      synthesize: async (_text, signal) => {
        synthCalls += 1;
        if (synthCalls === 1) return { sampleRate: 16_000, pcm: fragment1 };
        return await new Promise<ITtsResult>(resolve => {
          if (signal?.aborted) {
            resolve({ sampleRate: 16_000, pcm: Buffer.alloc(0) });
            return;
          }
          signal?.addEventListener('abort', () => {
            resolve({ sampleRate: 16_000, pcm: Buffer.alloc(0) });
          }, { once: true });
        });
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => synthCalls === 2, 'second fragment synthesis pending');
    client.send(JSON.stringify({ type: 'cancel' }));
    await delay(150);
    assert.equal(jsonFrames('tts_start').length, 0);
    assert.equal(jsonFrames('tts_end').length, 0);
    assert.equal(frames.filter(frame => frame.binary).length, 0);
    assert.ok(jsonFrames('ready').length >= 2);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator waits for Smart Turn complete=false before finalizing', async () => {
  const settings = createSettings();
  let turnCalls = 0;
  let transcribeCalls = 0;
  const { factory } = createProviders({
    asr: {
      transcribe: async () => {
        transcribeCalls += 1;
        return 'Привет';
      },
      checkTurn: async () => {
        turnCalls += 1;
        if (turnCalls === 1) return { complete: false, probability: 0.2 };
        return { complete: true, probability: 0.9 };
      },
    },
    llm: { chat: async () => ({ content: 'Ответ', toolCalls: [] }) },
    tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(200, 0) }) },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');

    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });

    await waitFor(() => turnCalls === 1, 'first turn check');
    await delay(50);
    assert.equal(transcribeCalls, 0);
    assert.equal(jsonFrames('request').length, 0);

    // Smart Turn asked for more audio: continue speech and silence, then complete.
    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end after complete turn');
    assert.equal(turnCalls, 2);
    assert.equal(transcribeCalls, 1);
    assert.equal(jsonFrames('request')[0]?.text, 'Привет');
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('speech_end finalizes immediately using pre-roll when hub VAD has not started', async () => {
  const settings = createVoiceSettings();
  settings.save({
    vad: { silenceMs: 5_000, maxUtteranceMs: 8_000, threshold: 150 },
    tts: { sampleRate: 16_000 },
  });
  let asrPcmLength = 0;
  const { factory } = createProviders({
    asr: {
      transcribe: async pcm => {
        asrPcmLength = pcm.length;
        return 'Привет';
      },
    },
    llm: { chat: async () => ({ content: 'Готово.', toolCalls: [] }) },
    tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(200, 0) }) },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');

    const preRoll = pcmChunk(100, 100);
    client.send(preRoll, { binary: true });
    client.send(JSON.stringify({ type: 'speech_end' }));

    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end after speech_end');
    assert.equal(asrPcmLength, preRoll.length);
    assert.equal(jsonFrames('request')[0]?.text, 'Привет');
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('speech_end runs Smart Turn check before finalizing', async () => {
  const settings = createVoiceSettings();
  settings.save({
    vad: { silenceMs: 5_000, maxUtteranceMs: 8_000, threshold: 150 },
    tts: { sampleRate: 16_000 },
  });
  let turnCalls = 0;
  let transcribeCalls = 0;
  const { factory } = createProviders({
    asr: {
      transcribe: async () => {
        transcribeCalls += 1;
        return 'Привет';
      },
      checkTurn: async () => {
        turnCalls += 1;
        if (turnCalls === 1) return { complete: false, probability: 0.2 };
        return { complete: true, probability: 0.9 };
      },
    },
    llm: { chat: async () => ({ content: 'Ответ', toolCalls: [] }) },
    tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(200, 0) }) },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');
    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(JSON.stringify({ type: 'speech_end' }));
    await waitFor(() => turnCalls === 1, 'first turn check');
    await delay(50);
    assert.equal(transcribeCalls, 0);

    client.send(JSON.stringify({ type: 'speech_end' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end after complete turn');
    assert.equal(turnCalls, 2);
    assert.equal(transcribeCalls, 1);
    assert.equal(jsonFrames('request')[0]?.text, 'Привет');
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('assistant answer is clamped to two short spoken sentences', async () => {
  const settings = createSettings();
  let llmCalls = 0;
  const { factory } = createProviders({
    llm: {
      chat: async () => {
        llmCalls += 1;
        if (llmCalls === 1) {
          return {
            content: '**Готово**!\n- Первое предложение.\n- Второе предложение.\n- Третье предложение.',
            toolCalls: [],
          };
        }
        return {
          content: `Первое ${'очень длинное '.repeat(30)}предложение. Второе.`,
          toolCalls: [],
        };
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'first tts_end');
    const first = String(jsonFrames('answer')[0]?.text);
    assert.equal(first, 'Готово! Первое предложение.');
    assert.ok(!first.includes('*'));

    client.send(JSON.stringify({ type: 'text', text: 'Расскажи' }));
    await waitFor(() => jsonFrames('tts_end').length === 2, 'second tts_end');
    const second = String(jsonFrames('answer')[1]?.text);
    assert.ok(second.length <= 200, `length ${second.length}`);
    assert.match(second, /[.!?…]$/);
    assert.ok(!second.includes('  '));
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator finalizes when Smart Turn returns null or throws', async () => {
  for (const mode of ['null', 'throw'] as const) {
    const settings = createSettings();
    let transcribeCalls = 0;
    const { factory } = createProviders({
      asr: {
        transcribe: async () => {
          transcribeCalls += 1;
          return 'Раз';
        },
        checkTurn: async () => {
          if (mode === 'throw') throw new Error('turn failed');
          return null;
        },
      },
      llm: { chat: async () => ({ content: 'Два', toolCalls: [] }) },
      tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(200, 0) }) },
    });
    const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
    const { client, jsonFrames } = await connectClient(proxy.url);
    try {
      await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
      client.send(JSON.stringify({ type: 'activate' }));
      await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');
      client.send(pcmChunk(2_000, 100), { binary: true });
      client.send(pcmChunk(0, 100), { binary: true });
      client.send(pcmChunk(0, 100), { binary: true });
      await waitFor(() => jsonFrames('tts_end').length === 1, `tts_end for ${mode}`);
      assert.equal(transcribeCalls, 1);
      assert.equal(jsonFrames('request')[0]?.text, 'Раз');
    } finally {
      client.terminate();
      await proxy.close();
    }
  }
});

test('cancel and activate during a pending Smart Turn check prevent late requests', async () => {
  const settings = createSettings();
  let transcribeCalls = 0;
  let checkStarts = 0;
  const resolvers: Array<(value: ITurnCheckResult | null) => void> = [];
  const { factory } = createProviders({
    asr: {
      transcribe: async () => {
        transcribeCalls += 1;
        return 'Поздно';
      },
      checkTurn: async (_pcm, _rate, signal) => {
        checkStarts += 1;
        return await new Promise<ITurnCheckResult | null>(resolve => {
          resolvers.push(resolve);
          signal?.addEventListener('abort', () => resolve(null), { once: true });
        });
      },
    },
    llm: { chat: async () => ({ content: 'Ответ', toolCalls: [] }) },
    tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(200, 0) }) },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');
    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    await waitFor(() => checkStarts === 1, 'first pending check');
    client.send(JSON.stringify({ type: 'cancel' }));
    await waitFor(() => jsonFrames('ready').length >= 2, 'ready after cancel');
    resolvers[0]?.({ complete: true, probability: 0.9 });
    await delay(100);
    assert.equal(transcribeCalls, 0);
    assert.equal(jsonFrames('request').length, 0);

    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 2, 'second listening');
    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    await waitFor(() => checkStarts === 2, 'second pending check');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 3, 'third listening');
    resolvers[1]?.({ complete: true, probability: 0.9 });
    await delay(100);
    assert.equal(transcribeCalls, 0);
    assert.equal(jsonFrames('request').length, 0);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('maxUtteranceMs finalizes immediately while Smart Turn is pending', async () => {
  const settings = createVoiceSettings();
  settings.save({
    vad: { silenceMs: 200, maxUtteranceMs: 1000 },
    tts: { sampleRate: 16_000 },
  });
  let turnCalls = 0;
  let transcribeCalls = 0;
  let resolveTurn: ((value: ITurnCheckResult | null) => void) | undefined;
  const { factory } = createProviders({
    asr: {
      transcribe: async () => {
        transcribeCalls += 1;
        return 'Длинно';
      },
      checkTurn: async () => {
        turnCalls += 1;
        return await new Promise<ITurnCheckResult | null>(resolve => {
          resolveTurn = resolve;
        });
      },
    },
    llm: { chat: async () => ({ content: 'Ок', toolCalls: [] }) },
    tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(200, 0) }) },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');
    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    await waitFor(() => turnCalls === 1, 'pending turn check');
    client.send(pcmChunk(2_000, 700), { binary: true });
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end after max utterance');
    assert.equal(transcribeCalls, 1);
    resolveTurn?.(null);
    assert.equal(jsonFrames('request')[0]?.text, 'Длинно');
    assert.equal(jsonFrames('request').length, 1);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator skips TTS for client and none output modes', async () => {
  for (const output of ['client', 'none'] as const) {
    const settings = createSettings();
    settings.save({ tts: { output } });
    let ttsCalls = 0;
    const { factory } = createProviders({
      tts: {
        synthesize: async () => {
          ttsCalls += 1;
          return { sampleRate: 16_000, pcm: Buffer.alloc(200, 0) };
        },
      },
      llm: { chat: async () => ({ content: `Ответ ${output}`, toolCalls: [] }) },
    });
    const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
    const hello = {
      ...TEST_HELLO,
      capabilities: {
        ...TEST_HELLO.capabilities,
        tts: { local: true },
      },
    };
    const { client, frames, jsonFrames } = await connectClient(proxy.url, hello);
    try {
      await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
      assert.equal(
        (jsonFrames('ready')[0]?.profile as { ttsOutput?: string } | undefined)?.ttsOutput,
        output,
      );
      client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
      await waitFor(() => jsonFrames('tts_end').length === 1, `tts_end for ${output}`);
      const answer = jsonFrames('answer')[0]!;
      const request = jsonFrames('request')[0]!;
      const ttsEnd = jsonFrames('tts_end')[0]!;
      assert.equal(answer.text, `Ответ ${output}`);
      assert.equal(answer.tts, output);
      assert.equal(answer.turnId, request.turnId);
      assert.equal(ttsEnd.turnId, request.turnId);
      assert.equal(ttsCalls, 0);
      assert.equal(jsonFrames('tts_start').length, 0);
      assert.equal(frames.filter(frame => frame.binary).length, 0);
    } finally {
      client.terminate();
      await proxy.close();
    }
  }
});

test('client TTS output falls back to hub without local TTS capabilities', async () => {
  const settings = createSettings();
  settings.save({ tts: { output: 'client' } });
  let ttsCalls = 0;
  const { factory } = createProviders({
    tts: {
      synthesize: async () => {
        ttsCalls += 1;
        return { sampleRate: 16_000, pcm: Buffer.alloc(400, 0) };
      },
    },
    llm: { chat: async () => ({ content: 'Ответ', toolCalls: [] }) },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    const profile = jsonFrames('ready')[0]?.profile as { ttsOutput?: string } | undefined;
    assert.equal(profile?.ttsOutput, 'hub');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame');
    assert.equal(jsonFrames('answer')[0]?.tts, 'hub');
    assert.equal(ttsCalls, 1);
    assert.ok(frames.some(frame => frame.binary));
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator handles text requests without ASR', async () => {
  const settings = createSettings();
  let asrCalls = 0;
  const { factory } = createProviders({
    asr: { transcribe: async () => {
      asrCalls += 1;
      return '';
    } },
    llm: { chat: async (_messages, tools) => {
      assert.ok(Array.isArray(tools));
      return { content: 'Ответ на текст', toolCalls: [] };
    } },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame');
    assert.equal(asrCalls, 0);
    assert.equal(jsonFrames('request')[0]?.text, 'Привет');
    assert.equal(jsonFrames('answer')[0]?.text, 'Ответ на текст');
    assert.equal(jsonFrames('answer')[0]?.tts, 'hub');
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('cancel aborts a long LLM turn and a new turn can start immediately', async () => {
  const settings = createSettings();
  let llmCalls = 0;
  const { factory } = createProviders({
    llm: {
      chat: async (_messages, _tools, signal) => {
        llmCalls += 1;
        if (llmCalls === 1) {
          return await new Promise<ILlmResponse>((_resolve, reject) => {
            const abort = (): void => reject(new Error('aborted'));
            if (signal?.aborted) {
              abort();
              return;
            }
            signal?.addEventListener('abort', abort, { once: true });
          });
        }
        return { content: 'Второй ответ', toolCalls: [] };
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Первый запрос' }));
    await waitFor(() => jsonFrames('request').length === 1, 'first request frame');
    await delay(50);
    client.send(JSON.stringify({ type: 'cancel' }));
    client.send(JSON.stringify({ type: 'text', text: 'Второй запрос' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end for second turn');
    await delay(50);

    const answers = jsonFrames('answer');
    assert.equal(answers.length, 1);
    assert.equal(answers[0]?.text, 'Второй ответ');
    assert.equal(answers[0]?.tts, 'hub');
    assert.equal(jsonFrames('error').length, 0);
    assert.deepEqual(jsonFrames('request').map(frame => frame.text), ['Первый запрос', 'Второй запрос']);
    const readyFrames = jsonFrames('ready');
    assert.ok(readyFrames.length >= 2);
    assert.ok(readyFrames.every(frame => frame.cancel === true && frame.protocol === 2));
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('cancel during TTS stops audio immediately and sends no tts_end', async () => {
  const settings = createSettings();
  const longPcm = Buffer.alloc(16_000 * 2 * 2, 0x33); // 2 seconds at 16 kHz
  const { factory } = createProviders({
    llm: { chat: async () => ({ content: 'Длинный ответ.', toolCalls: [] }) },
    tts: { synthesize: async (_text, signal) => {
      return await new Promise(resolve => {
        if (signal?.aborted) return;
        resolve({ sampleRate: 16_000, pcm: longPcm });
      });
    } },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Расскажи' }));
    await waitFor(() => jsonFrames('tts_start').length === 1, 'tts_start frame');
    await waitFor(() => frames.some(frame => frame.binary), 'first audio frame');
    const binaryBefore = frames.filter(frame => frame.binary).length;
    client.send(JSON.stringify({ type: 'cancel' }));
    await delay(300);
    const binaryAfter = frames.filter(frame => frame.binary).length;
    assert.equal(binaryAfter, binaryBefore);
    assert.equal(jsonFrames('tts_end').length, 0);
    assert.ok(jsonFrames('ready').length >= 2);
    assert.ok(jsonFrames('ready').every(frame => frame.cancel === true && frame.protocol === 2));

    // A new turn works after cancel.
    client.send(JSON.stringify({ type: 'text', text: 'Ещё раз' }));
    await waitFor(() => jsonFrames('answer').length === 2, 'second answer after cancel');
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator executes MCP tools during function calling', async () => {
  const settings = createSettings();
  const entity: IEntity = {
    id: 'dev-1/light.main',
    deviceId: 'dev-1',
    key: 'light.main',
    name: 'Свет',
    type: 'button',
    entityType: 'switch',
    icon: 'mdi:lightbulb',
    available: true,
    get: { value: false, status: 'live', updatedAt: 1, lastChanged: 1 },
    set: { kind: 'native', pending: false, status: 'idle', ack: 'state', queue: false, constraints: {} },
  };
  const objects = {
    snapshotView: () => ({
      devices: [{ deviceId: 'dev-1', name: 'Panel', online: true, entities: [entity] }],
    }),
  } as unknown as ObjectRegistry;
  const calls: Array<Pick<IActionRequest, 'deviceId' | 'entityKey' | 'value' | 'source'>> = [];
  const actions = {
    execute: async (input: IActionRequest) => {
      calls.push({
        deviceId: input.deviceId,
        entityKey: input.entityKey,
        value: input.value,
        source: input.source,
      });
      return { requestId: 'r-1', status: 'accepted', pending: false, commands: [], at: 1 };
    },
  } as unknown as ActionService;
  const stores: Record<string, Array<Record<string, unknown>>> = {
    areas: [{ id: 1, name: 'Кухня' }],
    areaAssignments: [{ id: 1, areaId: 1, targetId: 'dev-1' }],
  };
  const storeModel = ((key: string) => ({
    getAll: async () => stores[key] ?? [],
  })) as unknown as TStoreModelFactory;
  const deps = createVoiceDeps({ objects, actions, storeModel });

  let round = 0;
  const { factory } = createProviders({
    llm: {
      chat: async (messages, tools) => {
        round += 1;
        assert.ok(tools.some(tool => {
          const fn = tool.function as { name?: string } | undefined;
          return fn?.name === 'intent__HassTurnOn';
        }));
        if (round === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'call_1',
              type: 'function',
              function: { name: 'intent__HassTurnOn', arguments: JSON.stringify({ name: 'Свет' }) },
            }],
          };
        }
        const toolMessage = messages.find(message => message.role === 'tool');
        assert.ok(toolMessage?.content?.includes('action_done'));
        assert.equal(toolMessage?.tool_call_id, 'call_1');
        return { content: 'Включил свет', toolCalls: [] };
      },
    },
  });
  const proxy = await startProxy({ settings, deps, providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Включи свет на кухне' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame');
    assert.equal(jsonFrames('answer')[0]?.text, 'Включил свет');
    assert.deepEqual(calls, [{
      deviceId: 'dev-1',
      entityKey: 'light.main',
      value: true,
      source: 'voice',
    }]);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator reports error codes for LLM failures', async () => {
  const settings = createSettings();
  const { factory } = createProviders({
    llm: {
      chat: async () => {
        throw new Error('llm down');
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('error').length === 1, 'error frame');
    const errorFrame = jsonFrames('error')[0];
    assert.equal(errorFrame?.code, 'llm_error');
    assert.equal(typeof errorFrame?.message, 'string');
    assert.ok(String(errorFrame?.message).length > 0);
    assert.equal(typeof errorFrame?.turnId, 'string');
    await waitFor(() => jsonFrames('ready').length >= 2, 'recovery ready');
    assert.equal(jsonFrames('ready')[1]?.protocol, 2);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('cancel phrase via text ends the turn without request, LLM or TTS', async () => {
  const settings = createSettings();
  let llmCalls = 0;
  let ttsCalls = 0;
  const { factory } = createProviders({
    llm: {
      chat: async () => {
        llmCalls += 1;
        return { content: 'Не должно быть', toolCalls: [] };
      },
    },
    tts: {
      synthesize: async () => {
        ttsCalls += 1;
        return { sampleRate: 16_000, pcm: Buffer.alloc(200, 0) };
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: '  Стоп!  ' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame');

    assert.equal(llmCalls, 0);
    assert.equal(ttsCalls, 0);
    assert.equal(jsonFrames('request').length, 0);
    const answer = jsonFrames('answer')[0]!;
    assert.equal(answer.type, 'answer');
    assert.equal(answer.text, '');
    assert.equal(answer.tts, 'none');
    assert.equal(typeof answer.turnId, 'string');
    assert.equal(jsonFrames('tts_end')[0]?.turnId, answer.turnId);
    assert.equal(jsonFrames('tts_start').length, 0);
    assert.equal(frames.filter(frame => frame.binary).length, 0);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('cancel phrase via ASR ends the turn without request, LLM or TTS', async () => {
  const settings = createSettings();
  let llmCalls = 0;
  let ttsCalls = 0;
  const { factory } = createProviders({
    asr: {
      transcribe: async () => 'Отмена диалога.',
      health: fakeHealth,
    },
    llm: {
      chat: async () => {
        llmCalls += 1;
        return { content: 'Не должно быть', toolCalls: [] };
      },
    },
    tts: {
      synthesize: async () => {
        ttsCalls += 1;
        return { sampleRate: 16_000, pcm: Buffer.alloc(200, 0) };
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'activate' }));
    await waitFor(() => jsonFrames('listening').length === 1, 'listening frame');
    client.send(pcmChunk(2_000, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    client.send(pcmChunk(0, 100), { binary: true });
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame');

    assert.equal(llmCalls, 0);
    assert.equal(ttsCalls, 0);
    assert.equal(jsonFrames('request').length, 0);
    const answer = jsonFrames('answer')[0]!;
    assert.equal(answer.type, 'answer');
    assert.equal(answer.text, '');
    assert.equal(answer.tts, 'none');
    assert.equal(typeof answer.turnId, 'string');
    assert.equal(jsonFrames('tts_end')[0]?.turnId, answer.turnId);
    assert.equal(jsonFrames('tts_start').length, 0);
    assert.equal(frames.filter(frame => frame.binary).length, 0);
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator streams a long first fragment before later fragments finish synthesizing', async () => {
  const settings = createSettings();
  const fragment1 = Buffer.alloc(128_000, 0x11); // 4 s at 16 kHz (> 3 s prebuffer)
  const fragment2 = Buffer.alloc(2_000, 0x22);
  const events: string[] = [];
  const texts: string[] = [];
  const { factory } = createProviders({
    llm: {
      chat: async () => ({
        content: 'Первое предложение. Второе предложение.',
        toolCalls: [],
      }),
    },
    tts: {
      synthesize: async text => {
        const index = texts.length;
        texts.push(text);
        events.push(`synth:start:${index + 1}`);
        if (index === 1) await delay(400);
        events.push(`synth:end:${index + 1}`);
        return { sampleRate: 16_000, pcm: index === 0 ? fragment1 : fragment2 };
      },
    },
  });
  const proxy = await startProxy({ settings, deps: createFakeDeps(), providers: factory });
  const { client, frames, jsonFrames } = await connectClient(proxy.url);
  client.on('message', (data, isBinary) => {
    if (isBinary) {
      events.push('client:audio');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(toBuffer(data).toString('utf8'));
    } catch {
      return;
    }
    if (typeof parsed !== 'object' || parsed === null) return;
    const type = (parsed as { type?: unknown }).type;
    if (type === 'tts_start') events.push('client:tts_start');
  });
  try {
    await waitFor(() => jsonFrames('ready').length === 1, 'ready frame');
    client.send(JSON.stringify({ type: 'text', text: 'Привет' }));
    await waitFor(() => jsonFrames('tts_end').length === 1, 'tts_end frame', 10_000);

    assert.deepEqual(texts, ['Первое предложение.', 'Второе предложение.']);
    const ttsStartAt = events.indexOf('client:tts_start');
    const firstAudioAt = events.indexOf('client:audio');
    const secondSynthesizedAt = events.indexOf('synth:end:2');
    assert.ok(ttsStartAt >= 0, 'tts_start received');
    assert.ok(firstAudioAt >= 0, 'first audio received');
    assert.ok(secondSynthesizedAt >= 0, 'second fragment synthesized');
    assert.ok(
      firstAudioAt < secondSynthesizedAt,
      `first audio streamed before second synth finished: ${events.join(',')}`,
    );
    assert.equal(jsonFrames('tts_start').length, 1);
    assert.equal(jsonFrames('tts_end').length, 1);
    const audioFrames = frames.filter(frame => frame.binary);
    assert.deepEqual(
      Buffer.concat(audioFrames.map(frame => frame.data)),
      Buffer.concat([fragment1, fragment2]),
    );
  } finally {
    client.terminate();
    await proxy.close();
  }
});

test('orchestrator without deps sends not_configured error and closes', async () => {
  const settings = createSettings();
  const { factory } = createProviders();
  const proxy = await startProxy({ settings, providers: factory });
  const { client, jsonFrames } = await connectClient(proxy.url);
  try {
    await waitFor(() => jsonFrames('error').length === 1, 'not_configured error frame');
    assert.equal(jsonFrames('error')[0]?.code, 'not_configured');
  } finally {
    client.terminate();
    await proxy.close();
  }
});
