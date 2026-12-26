import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import type { IMcpDeps } from '@server/modules/voice/mcp.ts';
import {
  attachVoiceOrchestrator,
  type IVoiceClient,
} from '@server/modules/voice/orchestrator.ts';
import type {
  IAsrProvider,
  ILlmProvider,
  IProviderHealth,
  ITtsProvider,
  IVoiceProviders,
  TVoiceProvidersFactory,
} from '@server/modules/voice/providers.ts';
import { parseVoiceHello } from '@root/shared/voiceProtocol.ts';
import { createVoiceSessionHost } from '@server/modules/voice/sessionHost.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';
import { createVoiceTraceStore } from '@server/modules/voice/trace.ts';
import { createVoiceTraceRouter } from '@server/modules/voice/traceRoutes.ts';
import type { IVoiceTraceDraft } from '@root/shared/voiceTrace.ts';

class FakeClient extends EventEmitter implements IVoiceClient {
  readyState = 1;
  readonly json: Array<Record<string, unknown>> = [];
  readonly binary: Buffer[] = [];
  closed = false;

  send(data: string | Buffer | Uint8Array, _options?: { binary?: boolean }): void {
    if (typeof data === 'string') {
      this.json.push(JSON.parse(data) as Record<string, unknown>);
      return;
    }
    this.binary.push(Buffer.from(data));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit('close');
  }

  terminate(): void {
    this.close();
  }
}

const fakeHealth = async (): Promise<IProviderHealth> => ({ ok: true });

const fakeDeps: IMcpDeps = {
  loadEntities: async () => [],
  execute: async () => ({ status: 'accepted', pending: false }),
};

const waitFor = async (check: () => boolean, label: string, ms = 5_000): Promise<void> => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${label}`);
};

const pcmChunk = (amplitude: number, ms: number, sampleRate = 16_000): Buffer => {
  const samples = Math.max(1, Math.round((ms / 1000) * sampleRate));
  const buffer = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) buffer.writeInt16LE(amplitude, index * 2);
  return buffer;
};

const createProviders = (overrides: {
  asr?: Partial<IAsrProvider>;
  tts?: Partial<ITtsProvider>;
  llm?: Partial<ILlmProvider>;
} = {}): TVoiceProvidersFactory => {
  const asr: IAsrProvider = {
    transcribe: async () => 'Включи свет',
    health: fakeHealth,
    ...overrides.asr,
  };
  const tts: ITtsProvider = {
    synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(400, 0x11) }),
    health: fakeHealth,
    ...overrides.tts,
  };
  const llm: ILlmProvider = {
    chat: async () => ({ content: 'Свет включён', toolCalls: [] }),
    health: fakeHealth,
    ...overrides.llm,
  };
  return () => ({
    asr,
    tts,
    llm,
    health: async () => ({ asr: { ok: true }, tts: { ok: true }, llm: { ok: true } }),
  } satisfies IVoiceProviders);
};

const createSettings = () => {
  const settings = createVoiceSettings();
  settings.save({
    vad: { silenceMs: 200, maxUtteranceMs: 2000 },
    tts: { sampleRate: 16_000 },
  });
  return settings;
};

const startTraceApi = async () => {
  const store = createVoiceTraceStore();
  const app = express();
  app.use('/api/v1/voice/trace', createVoiceTraceRouter({ store }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Trace test server failed to bind');
  return {
    store,
    url: `http://127.0.0.1:${address.port}/api/v1/voice/trace`,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => (error ? reject(error) : resolve()));
    }),
  };
};

test('voice trace store keeps a ring, filters, truncates and clears', () => {
  const sinkEvents: number[] = [];
  const store = createVoiceTraceStore({
    maxEvents: 3,
    sink: event => {
      sinkEvents.push(event.id);
      throw new Error('sink exploded');
    },
  });

  const first = store.push({
    sessionId: 's-1',
    endpointId: 'web:one',
    endpointName: 'Web One',
    model: 'vuesp-hub-web',
    stage: 'session',
    event: 'hello',
    data: {
      apiKey: 'super-secret',
      nested: { token: 'secret-token', long: 'x'.repeat(2_000) },
    },
  });
  assert.equal(first.id, 1);
  assert.equal(typeof first.at, 'number');
  assert.deepEqual(sinkEvents, [1]);
  assert.equal(first.data?.apiKey, '[redacted]');
  const nested = first.data?.nested as { token?: string; long?: string } | undefined;
  assert.equal(nested?.token, '[redacted]');
  assert.ok((nested?.long?.length ?? 0) <= 1_001);

  const second = store.push({
    sessionId: 's-1',
    endpointId: 'web:one',
    stage: 'input',
    event: 'activate',
  });
  const third = store.push({
    sessionId: 's-2',
    endpointId: 'esp32:two',
    stage: 'output',
    event: 'answer',
    text: 'Ответ',
    bytes: 128,
    durationMs: 12.3456,
  });
  const fourth = store.push({
    sessionId: 's-1',
    endpointId: 'web:one',
    stage: 'asr',
    event: 'asr.done',
    durationMs: 50,
  });

  const all = store.list();
  assert.deepEqual(all.events.map(event => event.id), [second.id, third.id, fourth.id]);
  assert.equal(all.total, 3);
  assert.equal(all.latestId, fourth.id);

  assert.deepEqual(store.list({ afterId: second.id }).events.map(event => event.id), [third.id, fourth.id]);
  assert.deepEqual(store.list({ sessionId: 's-1' }).events.map(event => event.id), [second.id, fourth.id]);
  assert.deepEqual(store.list({ endpointId: 'esp32:two' }).events.map(event => event.id), [third.id]);
  assert.deepEqual(store.list({ limit: 1 }).events.map(event => event.id), [fourth.id]);
  assert.deepEqual(store.list({ afterId: second.id, limit: 1 }).events.map(event => event.id), [third.id]);

  const rounded = store.list({ sessionId: 's-2' }).events[0]!;
  assert.equal(rounded.bytes, 128);
  assert.equal(rounded.durationMs, 12.346);

  store.clear();
  assert.deepEqual(store.list(), { events: [], total: 0, latestId: 0 });
  const afterClear = store.push({
    sessionId: 's-1',
    endpointId: 'web:one',
    stage: 'session',
    event: 'ready',
  });
  assert.ok(afterClear.id > fourth.id);
});

test('voice trace router lists events with query filters and clears them', async () => {
  const api = await startTraceApi();
  try {
    const one = api.store.push({
      sessionId: 's-1',
      endpointId: 'web:one',
      stage: 'session',
      event: 'hello',
    });
    const two = api.store.push({
      sessionId: 's-1',
      endpointId: 'web:one',
      stage: 'output',
      event: 'answer',
      turnId: 't_1',
    });
    api.store.push({
      sessionId: 's-2',
      endpointId: 'esp32:two',
      stage: 'input',
      event: 'text',
      turnId: 't_1',
    });

    const initial = await fetch(api.url);
    assert.equal(initial.status, 200);
    const initialBody = await initial.json() as { events: Array<{ id: number }>; total: number; latestId: number };
    assert.equal(initialBody.events.length, 3);
    assert.equal(initialBody.total, 3);
    assert.equal(initialBody.latestId, 3);

    const after = await fetch(`${api.url}?afterId=${one.id}&limit=1`);
    const afterBody = await after.json() as { events: Array<{ id: number }>; total: number; latestId: number };
    assert.deepEqual(afterBody.events.map(event => event.id), [two.id]);
    assert.equal(afterBody.total, 2);
    assert.equal(afterBody.latestId, 3);

    const filtered = await fetch(`${api.url}?endpointId=esp32%3Atwo&sessionId=s-2`);
    const filteredBody = await filtered.json() as { events: Array<{ event: string }>; total: number };
    assert.deepEqual(filteredBody.events.map(event => event.event), ['text']);
    assert.equal(filteredBody.total, 1);

    const deleted = await fetch(api.url, { method: 'DELETE' });
    assert.equal(deleted.status, 200);
    assert.deepEqual(await deleted.json(), { ok: true });
    const empty = await fetch(api.url);
    const emptyBody = await empty.json() as { events: unknown[]; total: number; latestId: number };
    assert.deepEqual(emptyBody, { events: [], total: 0, latestId: 0 });
  } finally {
    await api.close();
  }
});

test('orchestrator traces a text turn with tool calls and TTS output', async () => {
  const settings = createSettings().get();
  const client = new FakeClient();
  const drafts: IVoiceTraceDraft[] = [];
  let llmRound = 0;
  const providers = createProviders({
    llm: {
      chat: async () => {
        llmRound += 1;
        if (llmRound === 1) {
          return {
            content: '',
            toolCalls: [{
              id: 'call-1',
              type: 'function',
              function: {
                name: 'homeassistant__GetLiveContext',
                arguments: JSON.stringify({ name: 'Свет' }),
              },
            }],
          };
        }
        return { content: 'Готово', toolCalls: [] };
      },
    },
    tts: {
      synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(200, 0x22) }),
    },
  })(settings);

  const session = attachVoiceOrchestrator(client, {
    settings,
    deps: fakeDeps,
    providers,
    sessionId: 'session-text',
    endpointId: 'web:test',
    profile: {
      id: 'default',
      name: 'Default',
      ttsOutput: 'hub',
      tts: { provider: 'sherpa', model: 'test-tts', voice: 'dmitri', sampleRate: 16_000 },
    },
    trace: draft => drafts.push(draft),
  });
  try {
    assert.equal(client.json[0]?.type, 'ready');
    client.emit('message', Buffer.from(JSON.stringify({ type: 'text', text: 'Включи свет' })), false);
    await waitFor(() => client.json.some(item => item.type === 'tts_end'), 'tts_end');
    await waitFor(() => drafts.some(draft => draft.stage === 'output' && draft.event === 'tts_audio'), 'tts_audio trace');

    const find = (stage: string, event: string) =>
      drafts.find(draft => draft.stage === stage && draft.event === event);
    const request = client.json.find(item => item.type === 'request');
    const turnId = request?.turnId;
    assert.equal(typeof turnId, 'string');

    assert.equal(find('input', 'text')?.text, 'Включи свет');
    assert.equal(find('input', 'text')?.turnId, turnId);
    assert.equal(find('llm', 'llm.start')?.data?.provider, settings.llm.provider);
    assert.equal(find('llm', 'llm.start')?.data?.model, settings.llm.model);
    assert.equal(find('llm', 'llm.start')?.data?.toolsEnabled, true);

    const toolCall = find('tool', 'tool.call');
    assert.equal(toolCall?.text, 'homeassistant__GetLiveContext');
    assert.deepEqual(toolCall?.data?.arguments, { name: 'Свет' });
    const toolResult = find('tool', 'tool.result');
    assert.ok((toolResult?.durationMs ?? -1) >= 0);
    assert.equal(typeof toolResult?.data?.success, 'boolean');
    assert.equal(typeof toolResult?.data?.result, 'string');

    const llmDone = find('llm', 'llm.done');
    assert.ok((llmDone?.durationMs ?? -1) >= 0);
    assert.equal(llmDone?.text, 'Готово');
    assert.equal(llmDone?.data?.toolCalls, 1);

    const ttsStart = find('tts', 'tts.start');
    assert.equal(ttsStart?.data?.provider, 'sherpa');
    assert.equal(ttsStart?.data?.model, settings.tts.model);
    assert.equal(ttsStart?.data?.voice, settings.tts.voice);
    assert.equal(ttsStart?.data?.sampleRate, 16_000);
    assert.equal(ttsStart?.data?.ttsOutput, 'hub');

    const ttsDone = find('tts', 'tts.done');
    assert.ok((ttsDone?.durationMs ?? -1) >= 0);
    assert.equal(ttsDone?.bytes, 200);
    assert.equal(ttsDone?.data?.sampleRate, 16_000);
    assert.equal(ttsDone?.data?.chunks, 1);

    const outputEvents = drafts.filter(draft => draft.stage === 'output').map(draft => draft.event);
    assert.ok(outputEvents.includes('ready'));
    assert.ok(outputEvents.includes('request'));
    assert.ok(outputEvents.includes('answer'));
    assert.ok(outputEvents.includes('tts_start'));
    assert.ok(outputEvents.includes('tts_end'));
    assert.ok(outputEvents.includes('tts_audio'));
    assert.equal(find('output', 'request')?.text, 'Включи свет');
    assert.equal(find('output', 'answer')?.text, 'Готово');
    assert.equal(find('output', 'answer')?.data?.tts, 'hub');
    assert.equal(find('output', 'tts_start')?.data?.sampleRate, 16_000);
    assert.equal(find('output', 'tts_audio')?.bytes, 200);
    assert.equal(find('output', 'tts_audio')?.data?.chunks, 1);
  } finally {
    session.close();
  }
});

test('orchestrator traces activate, speech and ASR stages for an audio utterance', async () => {
  const settings = createSettings().get();
  const client = new FakeClient();
  const drafts: IVoiceTraceDraft[] = [];
  const providers = createProviders({
    asr: { transcribe: async () => 'Включи свет' },
    llm: { chat: async () => ({ content: 'Свет включён', toolCalls: [] }) },
    tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(400, 0x33) }) },
  })(settings);

  const session = attachVoiceOrchestrator(client, {
    settings,
    deps: fakeDeps,
    providers,
    sessionId: 'session-audio',
    endpointId: 'esp32:test',
    profile: {
      id: 'default',
      name: 'Default',
      ttsOutput: 'hub',
      tts: { provider: 'sherpa', model: 'test-tts', voice: 'dmitri', sampleRate: 16_000 },
    },
    trace: draft => drafts.push(draft),
  });
  try {
    client.emit('message', Buffer.from(JSON.stringify({ type: 'activate' })), false);
    await waitFor(() => client.json.some(item => item.type === 'listening'), 'listening');
    client.emit('message', pcmChunk(2_000, 100), true);
    client.emit('message', pcmChunk(0, 100), true);
    client.emit('message', pcmChunk(0, 100), true);
    client.emit('message', pcmChunk(0, 100), true);
    await waitFor(() => client.json.some(item => item.type === 'tts_end'), 'tts_end');
    await waitFor(() => drafts.some(draft => draft.stage === 'output' && draft.event === 'tts_audio'), 'tts_audio trace');

    const find = (stage: string, event: string) =>
      drafts.find(draft => draft.stage === stage && draft.event === event);

    assert.equal(find('input', 'activate') !== undefined, true);
    const speechStarts = drafts.filter(draft => draft.stage === 'vad' && draft.event === 'speech_start');
    assert.equal(speechStarts.length, 1);
    assert.ok((speechStarts[0]?.bytes ?? 0) > 0);

    const utterance = find('input', 'utterance');
    assert.ok((utterance?.bytes ?? 0) > 0);
    assert.ok((utterance?.durationMs ?? -1) >= 0);
    assert.ok(typeof utterance?.data?.frames === 'number' && (utterance.data.frames as number) >= 2);
    assert.ok(typeof utterance?.data?.audioMs === 'number');

    const asrStart = find('asr', 'asr.start');
    assert.equal(asrStart?.bytes, utterance?.bytes);
    assert.equal(asrStart?.data?.sampleRate, 16_000);
    const asrDone = find('asr', 'asr.done');
    assert.ok((asrDone?.durationMs ?? -1) >= 0);
    assert.equal(asrDone?.text, 'Включи свет');

    const llmDone = find('llm', 'llm.done');
    assert.ok((llmDone?.durationMs ?? -1) >= 0);
    assert.equal(llmDone?.text, 'Свет включён');

    const ttsDone = find('tts', 'tts.done');
    assert.ok((ttsDone?.durationMs ?? -1) >= 0);
    assert.equal(ttsDone?.bytes, 400);
    assert.equal(ttsDone?.data?.chunks, 1);

    const request = find('output', 'request');
    assert.equal(request?.text, 'Включи свет');
    assert.equal(find('output', 'tts_audio')?.bytes, 400);
    const turnId = request?.turnId;
    assert.equal(typeof turnId, 'string');
    assert.equal(utterance?.turnId, turnId);
    assert.equal(asrDone?.turnId, turnId);
  } finally {
    session.close();
  }
});

test('session host traces hello, ready, close and rejection errors', async () => {
  const settings = createSettings();
  const store = createVoiceTraceStore();
  const host = createVoiceSessionHost({
    settings,
    deps: fakeDeps,
    providers: createProviders(),
    trace: store,
  });
  const helloResult = parseVoiceHello({
    type: 'hello',
    protocol: 2,
    deviceId: 'test-device',
    deviceKind: 'web',
    model: 'vuesp-hub-test',
    name: 'Test Web',
    firmware: '1.2.3',
    capabilities: {
      audio: {
        input: { format: 'pcm16', sampleRate: 16_000 },
        output: { format: 'pcm16', sampleRates: [16_000] },
      },
      tts: { local: false },
      display: { text: true },
      transport: 'web',
    },
  });
  assert.equal(helloResult.ok, true);
  if (!helloResult.ok) return;
  const client = new FakeClient();
  try {
    host.accept(client, helloResult.hello);
    await waitFor(() => client.json.some(item => item.type === 'ready'), 'ready frame');
    let response = store.list();
    const helloEvent = response.events.find(event => event.stage === 'session' && event.event === 'hello');
    assert.ok(helloEvent);
    assert.equal(helloEvent.endpointId, 'web:test-device');
    assert.equal(helloEvent.endpointName, 'Test Web');
    assert.equal(helloEvent.model, 'vuesp-hub-test');
    assert.equal(helloEvent.data?.deviceKind, 'web');
    assert.equal(helloEvent.data?.firmware, '1.2.3');
    assert.equal(helloEvent.data?.profileId, 'default');
    assert.equal(helloEvent.data?.profileName, 'Default');
    assert.equal(helloEvent.data?.ttsOutput, 'hub');
    const helloData = helloEvent.data as { settings?: Record<string, Record<string, unknown>> } | undefined;
    assert.equal(helloData?.settings?.asr?.model, settings.get().asr.model);
    assert.equal(helloData?.settings?.tts?.voice, settings.get().tts.voice);
    assert.equal(helloData?.settings?.llm?.provider, settings.get().llm.provider);
    assert.equal(helloData?.settings?.vad?.silenceMs, settings.get().vad.silenceMs);
    assert.equal(JSON.stringify(helloEvent).includes('apiKey'), false);

    const readyEvent = response.events.find(event => event.stage === 'session' && event.event === 'ready');
    assert.ok(readyEvent);
    assert.ok((readyEvent.durationMs ?? -1) >= 0);
    assert.ok(response.events.some(event => event.stage === 'output' && event.event === 'ready'));

    client.emit('close');
    response = store.list();
    const closeEvent = response.events.find(event => event.stage === 'session' && event.event === 'close');
    assert.ok(closeEvent);
    assert.ok((closeEvent.durationMs ?? -1) >= 0);
    assert.equal(closeEvent.data?.reason, 'client_close');
  } finally {
    host.close();
  }

  const errorStore = createVoiceTraceStore();
  const rejectingHost = createVoiceSessionHost({
    settings,
    providers: createProviders(),
    trace: errorStore,
  });
  const rejectedClient = new FakeClient();
  try {
    rejectingHost.accept(rejectedClient, helloResult.hello);
    const events = errorStore.list().events;
    const errorEvent = events.find(event => event.stage === 'session' && event.event === 'error');
    assert.ok(errorEvent);
    assert.equal(errorEvent.data?.code, 'not_configured');
    assert.equal(rejectedClient.json[0]?.type, 'error');
  } finally {
    rejectingHost.close();
  }
});
