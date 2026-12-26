import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import type { DeviceRuntime } from '@core/application/deviceRuntime.ts';
import { createVoiceDeviceBridge } from '@server/modules/voice/deviceBridge.ts';
import type { IMcpDeps } from '@server/modules/voice/mcp.ts';
import type {
  IAsrProvider,
  ILlmProvider,
  IProviderHealth,
  ITtsProvider,
  IVoiceProviders,
  TVoiceProvidersFactory,
} from '@server/modules/voice/providers.ts';
import { createVoiceProfilesStore } from '@server/modules/voice/profilesStore.ts';
import { createVoiceSessionRegistry } from '@server/modules/voice/sessionRegistry.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';

interface ISentText {
  target: string;
  text: string;
}

interface ISentBinary {
  target: string;
  data: Buffer;
}

class FakeRuntime extends EventEmitter {
  readonly sentText: ISentText[] = [];
  readonly sentBinary: ISentBinary[] = [];

  sendText(target: string, text: string): boolean {
    this.sentText.push({ target, text });
    return true;
  }

  sendBinary(target: string, data: Buffer | Uint8Array): boolean {
    this.sentBinary.push({ target, data: Buffer.from(data) });
    return true;
  }
}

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

const fakeHealth = async (): Promise<IProviderHealth> => ({ ok: true });

const createProviders = (ttsPcm: Buffer): TVoiceProvidersFactory => {
  const asr: IAsrProvider = {
    transcribe: async () => 'Включи свет',
    health: fakeHealth,
  };
  const tts: ITtsProvider = {
    synthesize: async () => ({ sampleRate: 16_000, pcm: ttsPcm }),
    health: fakeHealth,
  };
  const llm: ILlmProvider = {
    chat: async () => ({ content: 'Свет включён', toolCalls: [] }),
    health: fakeHealth,
  };
  return () => ({
    asr,
    tts,
    llm,
    health: async () => ({ asr: { ok: true }, tts: { ok: true }, llm: { ok: true } }),
  } satisfies IVoiceProviders);
};

const fakeDeps: IMcpDeps = {
  loadEntities: async () => [],
  execute: async () => ({ status: 'accepted', pending: false }),
};

const makeHello = (): Record<string, unknown> => ({
  type: 'hello',
  protocol: 2,
  deviceId: 'kitchen-1',
  deviceKind: 'esp32',
  model: 'vuesp-assistant',
  name: 'Kitchen Assistant',
  firmware: '1.0.0',
  capabilities: {
    audio: {
      input: { format: 'pcm16', sampleRate: 16_000 },
      output: { format: 'pcm16', sampleRates: [16_000] },
    },
    tts: { local: false },
    display: { text: true },
    transport: 'ws',
  },
});

const createHarness = (ttsPcm?: Buffer) => {
  const settings = createVoiceSettings();
  settings.save({
    vad: { silenceMs: 200, maxUtteranceMs: 2000 },
    tts: { sampleRate: 16_000 },
  });
  const profilesStore = createVoiceProfilesStore({ defaultSettings: () => settings.get() });
  const sessions = createVoiceSessionRegistry();
  const runtime = new FakeRuntime();
  const pcm = ttsPcm ?? Buffer.alloc(6_000, 0x22);
  const bridge = createVoiceDeviceBridge({
    runtime: runtime as unknown as DeviceRuntime<unknown>,
    voice: {
      settings,
      profilesStore,
      sessions,
      deps: fakeDeps,
      providers: createProviders(pcm),
    },
  });
  const jsonTexts = (target: string): Array<Record<string, unknown>> => {
    const frames: Array<Record<string, unknown>> = [];
    for (const item of runtime.sentText) {
      if (item.target !== target) continue;
      try {
        const parsed: unknown = JSON.parse(item.text);
        if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
          frames.push(parsed as Record<string, unknown>);
        }
      } catch {
        // Not a JSON frame (for example diagnostics).
      }
    }
    return frames;
  };
  const use = (target: Record<string, string> = {}) => ({
    emit: (payload: Record<string, unknown>) => runtime.emit('data', { uuid: 'dev-uuid', ip: '192.0.2.10', name: 'Kitchen', ...target, ...payload }),
  });
  return { settings, profilesStore, sessions, runtime, bridge, jsonTexts, use, ttsPcm: pcm };
};

test('device bridge sends voice_open, starts session on hello, relays audio and TTS', async () => {
  const harness = createHarness();
  const { runtime, sessions, profilesStore, bridge, jsonTexts, use, ttsPcm } = harness;
  const target = 'dev-uuid';
  const device = use();
  try {
    device.emit({ event: 'open' });
    assert.deepEqual(
      runtime.sentText.filter(item => item.target === target).map(item => item.text),
      ['{"type":"voice_open"}'],
    );

    device.emit({ event: 'voice-text', text: JSON.stringify(makeHello()) });
    await waitFor(() => jsonTexts(target).some(frame => frame.type === 'ready'), 'ready frame');
    const ready = jsonTexts(target).find(frame => frame.type === 'ready')!;
    assert.equal(ready.protocol, 2);
    assert.equal(ready.endpointId, 'esp32:kitchen-1');
    assert.equal(profilesStore.listEndpoints().length, 1);
    assert.equal(profilesStore.listEndpoints()[0]?.id, 'esp32:kitchen-1');
    assert.equal(sessions.list().length, 1);

    device.emit({ event: 'voice-text', text: JSON.stringify({ type: 'activate' }) });
    await waitFor(() => jsonTexts(target).some(frame => frame.type === 'listening'), 'listening frame');

    const audioFrames = [
      pcmChunk(2_000, 100),
      pcmChunk(0, 100),
      pcmChunk(0, 100),
      pcmChunk(0, 100),
    ];
    for (const audio of audioFrames) device.emit({ event: 'voice-audio', audio });
    await waitFor(() => jsonTexts(target).some(frame => frame.type === 'tts_end'), 'tts_end frame');

    const request = jsonTexts(target).find(frame => frame.type === 'request')!;
    const answer = jsonTexts(target).find(frame => frame.type === 'answer')!;
    const ttsStart = jsonTexts(target).find(frame => frame.type === 'tts_start')!;
    const ttsEnd = jsonTexts(target).find(frame => frame.type === 'tts_end')!;
    assert.equal(request.text, 'Включи свет');
    assert.equal(answer.text, 'Свет включён');
    assert.equal(answer.tts, 'hub');
    assert.equal(answer.turnId, request.turnId);
    assert.equal(ttsStart.sampleRate, 16_000);
    assert.equal(ttsEnd.turnId, request.turnId);

    const binary = runtime.sentBinary.filter(item => item.target === target);
    assert.ok(binary.length >= Math.ceil(ttsPcm.length / 1024));
    for (const frame of binary) {
      assert.equal(frame.data[0], 0xff);
      assert.equal(frame.data[1], 0x01);
      assert.ok(frame.data.length - 2 <= 1024);
    }
    assert.deepEqual(Buffer.concat(binary.map(frame => frame.data.subarray(2))), ttsPcm);

    const readyCount = jsonTexts(target).filter(frame => frame.type === 'ready').length;
    device.emit({ event: 'voice-text', text: JSON.stringify({ type: 'cancel' }) });
    await waitFor(
      () => jsonTexts(target).filter(frame => frame.type === 'ready').length > readyCount,
      'ready after cancel',
    );

    device.emit({ event: 'close' });
    await waitFor(() => sessions.list().length === 0, 'session removed on device close');

    device.emit({ event: 'voice-text', text: JSON.stringify({ type: 'activate' }) });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(jsonTexts(target).filter(frame => frame.type === 'listening').length, 1);
  } finally {
    bridge.close();
  }
});

test('device bridge resolves target from ip/name and bridge.close tears down sessions', async () => {
  const harness = createHarness();
  const { runtime, sessions, bridge, jsonTexts } = harness;
  try {
    runtime.emit('data', { event: 'open', ip: '192.0.2.20', name: 'Hall' });
    assert.equal(runtime.sentText[0]?.target, '192.0.2.20');
    assert.equal(runtime.sentText[0]?.text, '{"type":"voice_open"}');

    runtime.emit('data', {
      event: 'voice-text',
      ip: '192.0.2.20',
      name: 'Hall',
      text: JSON.stringify(makeHello()),
    });
    await waitFor(() => jsonTexts('192.0.2.20').some(frame => frame.type === 'ready'), 'ready via ip');
    assert.equal(sessions.list().length, 1);
    assert.equal(runtime.listenerCount('data'), 1);

    runtime.emit('data', { event: 'error', name: 'Hall', ip: '192.0.2.20', error: new Error('socket dropped') });
    await waitFor(() => sessions.list().length === 0, 'session removed on device error');

    runtime.emit('data', {
      event: 'voice-text',
      ip: '192.0.2.20',
      text: JSON.stringify(makeHello()),
    });
    await waitFor(() => sessions.list().length === 1, 'session restarted');
    bridge.close();
    assert.equal(sessions.list().length, 0);
    assert.equal(runtime.listenerCount('data'), 0);
  } finally {
    bridge.close();
  }
});
