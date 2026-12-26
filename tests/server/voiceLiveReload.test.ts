import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';

import {
  normalizeVoiceSettings,
  toPublicVoiceSettings,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import type { IVoiceHelloMessage } from '@root/shared/voiceProtocol.ts';
import type { IMcpDeps } from '@server/modules/voice/mcp.ts';
import type { IVoiceClient } from '@server/modules/voice/orchestrator.ts';
import { createVoiceProfilesStore } from '@server/modules/voice/profilesStore.ts';
import type {
  IProviderHealth,
  IVoiceProviders,
  TVoiceProvidersFactory,
} from '@server/modules/voice/providers.ts';
import { createVoiceSessionHost } from '@server/modules/voice/sessionHost.ts';
import type { IVoiceSettingsFacade } from '@server/modules/voice/settings.ts';

class FakeVoiceClient extends EventEmitter implements IVoiceClient {
  readyState = 1;
  readonly json: Array<Record<string, unknown>> = [];
  readonly audio: Buffer[] = [];
  closeCalls = 0;
  terminateCalls = 0;
  private closed = false;
  private terminated = false;

  send(data: string | Buffer | Uint8Array, _options?: { binary?: boolean }): void {
    if (typeof data === 'string') {
      this.json.push(JSON.parse(data) as Record<string, unknown>);
      return;
    }
    this.audio.push(Buffer.from(data));
  }

  close(_code?: number): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCalls += 1;
    this.readyState = 3;
    this.emit('close');
  }

  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    this.terminateCalls += 1;
    this.close();
  }
}

interface IObjectSettingsFacade extends IVoiceSettingsFacade {
  save(input: unknown): IVoiceSettings;
}

const createObjectSettingsFacade = (
  initial: IVoiceSettings = normalizeVoiceSettings({}),
): IObjectSettingsFacade => {
  let current = initial;
  return {
    get: () => normalizeVoiceSettings(current),
    getPublic: () => toPublicVoiceSettings(current),
    save: (input: unknown) => {
      current = normalizeVoiceSettings(input, current);
      return toPublicVoiceSettings(current);
    },
  };
};

const fakeHealth = async (): Promise<IProviderHealth> => ({ ok: true });

const fakeDeps: IMcpDeps = {
  loadEntities: async () => [],
  execute: async () => ({ status: 'accepted', pending: false }),
};

const createHello = (): IVoiceHelloMessage => ({
  type: 'hello',
  protocol: 2,
  deviceId: 'live-device',
  deviceKind: 'web',
  model: 'vuesp-hub-web',
  name: 'Live Web',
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

const waitFor = async (check: () => boolean, label: string, ms = 5_000): Promise<void> => {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error(`Timed out: ${label}`);
};

const jsonFrames = (client: FakeVoiceClient, type?: string): Array<Record<string, unknown>> =>
  client.json.filter(frame => type === undefined || frame.type === type);

const readyFrames = (client: FakeVoiceClient): Array<Record<string, unknown>> =>
  jsonFrames(client, 'ready');

test('voice session reload keeps the connection and applies settings and new providers', async () => {
  const settings = createObjectSettingsFacade(normalizeVoiceSettings({
    vad: { silenceMs: 200, maxUtteranceMs: 2_000 },
    tts: { sampleRate: 16_000 },
  }));
  const initial = settings.get();
  const profilesStore = createVoiceProfilesStore({ defaultSettings: () => settings.get() });
  const captured: IVoiceSettings[] = [];
  let providerCount = 0;
  const providersFactory: TVoiceProvidersFactory = current => {
    captured.push(current);
    providerCount += 1;
    const revision = providerCount;
    const pcm = Buffer.alloc(400, revision);
    return {
      asr: { transcribe: async () => `asr-${revision}`, health: fakeHealth },
      tts: { synthesize: async () => ({ sampleRate: 16_000, pcm }), health: fakeHealth },
      llm: {
        chat: async () => ({ content: `answer-${revision}`, toolCalls: [] }),
        health: fakeHealth,
      },
      health: async () => ({
        asr: { ok: true },
        tts: { ok: true },
        llm: { ok: true },
      }),
    } satisfies IVoiceProviders;
  };
  const host = createVoiceSessionHost({
    settings,
    profilesStore,
    deps: fakeDeps,
    providers: providersFactory,
  });
  const client = new FakeVoiceClient();
  try {
    host.accept(client, createHello());
    await waitFor(() => readyFrames(client).length === 1, 'initial ready');
    assert.equal(captured.length, 1);
    assert.equal(captured[0]?.asr.model, initial.asr.model);
    assert.equal(captured[0]?.tts.voice, initial.tts.voice);
    const readyBefore = readyFrames(client)[0]!;
    assert.equal((readyBefore.profile as { id?: string }).id, 'default');

    settings.save({
      asr: { model: 'asr-reloaded' },
      tts: { provider: 'gigaedge', model: 'tts-reloaded', voice: 'irina', sampleRate: 24_000 },
      llm: { model: 'llm-reloaded' },
    });
    host.reload();

    assert.equal(client.readyState, 1);
    assert.equal(client.closeCalls, 0);
    assert.equal(client.terminateCalls, 0);

    await waitFor(() => readyFrames(client).length === 2, 'ready after reload');
    assert.equal(client.readyState, 1);
    assert.equal(client.closeCalls, 0);
    assert.equal(client.terminateCalls, 0);

    const readyAfter = readyFrames(client)[1]!;
    assert.equal(readyAfter.type, 'ready');
    assert.equal(readyAfter.protocol, 2);
    assert.equal(readyAfter.sessionId, readyBefore.sessionId);
    assert.equal(readyAfter.endpointId, readyBefore.endpointId);
    assert.deepEqual(readyAfter.profile, {
      id: 'default',
      name: 'Default',
      ttsOutput: 'hub',
      tts: {
        provider: 'gigaedge',
        model: 'tts-reloaded',
        voice: 'irina',
        sampleRate: 24_000,
      },
    });

    assert.equal(captured.length, 2);
    assert.notEqual(captured[1], captured[0]);
    assert.equal(captured[1]?.asr.model, 'asr-reloaded');
    assert.equal(captured[1]?.tts.provider, 'gigaedge');
    assert.equal(captured[1]?.tts.model, 'tts-reloaded');
    assert.equal(captured[1]?.tts.voice, 'irina');
    assert.equal(captured[1]?.tts.sampleRate, 24_000);
    assert.equal(captured[1]?.llm.model, 'llm-reloaded');

    client.emit('message', Buffer.from(JSON.stringify({ type: 'text', text: 'Привет' }), 'utf8'), false);
    await waitFor(() => jsonFrames(client, 'tts_end').length === 1, 'tts_end after reload');
    assert.equal(jsonFrames(client, 'request')[0]?.text, 'Привет');
    assert.equal(jsonFrames(client, 'answer')[0]?.text, 'answer-2');
    assert.deepEqual(client.audio, [Buffer.alloc(400, 2)]);
    assert.deepEqual(jsonFrames(client, 'error'), []);
    assert.equal(client.closeCalls, 0);
    assert.equal(client.terminateCalls, 0);
  } finally {
    host.close();
  }
});

test('voice session reload applies profile overrides and endpoint assignment', async () => {
  const settings = createObjectSettingsFacade(normalizeVoiceSettings({
    vad: { silenceMs: 200, maxUtteranceMs: 2_000 },
    tts: { sampleRate: 16_000 },
  }));
  const profilesStore = createVoiceProfilesStore({ defaultSettings: () => settings.get() });
  const captured: IVoiceSettings[] = [];
  const providersFactory: TVoiceProvidersFactory = current => {
    captured.push(current);
    return {
      asr: { transcribe: async () => '', health: fakeHealth },
      tts: { synthesize: async () => ({ sampleRate: 16_000, pcm: Buffer.alloc(0) }), health: fakeHealth },
      llm: { chat: async () => ({ content: '', toolCalls: [] }), health: fakeHealth },
      health: async () => ({
        asr: { ok: true },
        tts: { ok: true },
        llm: { ok: true },
      }),
    } satisfies IVoiceProviders;
  };
  const host = createVoiceSessionHost({
    settings,
    profilesStore,
    deps: fakeDeps,
    providers: providersFactory,
  });
  const client = new FakeVoiceClient();
  try {
    host.accept(client, createHello());
    await waitFor(() => readyFrames(client).length === 1, 'initial ready');
    assert.equal((readyFrames(client)[0]?.profile as { id?: string }).id, 'default');

    const profile = profilesStore.createProfile({
      name: 'Kitchen',
      overrides: { tts: { voice: 'kitchen-voice', model: 'kitchen-model' } },
    });
    const assigned = profilesStore.assignProfile({ profileId: profile.id, endpointIds: ['web:live-device'] });
    assert.equal(assigned.updated, 1);
    host.reload();
    await waitFor(() => readyFrames(client).length === 2, 'ready after profile assignment');
    assert.equal(client.closeCalls, 0);
    assert.equal(client.terminateCalls, 0);
    assert.deepEqual(readyFrames(client)[1]?.profile, {
      id: profile.id,
      name: 'Kitchen',
      ttsOutput: 'hub',
      tts: {
        provider: settings.get().tts.provider,
        model: 'kitchen-model',
        voice: 'kitchen-voice',
        sampleRate: 16_000,
      },
    });
    assert.equal(captured[1]?.tts.voice, 'kitchen-voice');
    assert.equal(captured[1]?.tts.model, 'kitchen-model');

    profilesStore.updateProfile(profile.id, {
      name: 'Kitchen 2',
      overrides: { tts: { voice: 'kitchen-voice-2', model: 'kitchen-model-2' } },
    });
    host.reload();
    await waitFor(() => readyFrames(client).length === 3, 'ready after profile update');
    const updatedReady = readyFrames(client)[2]!;
    const updatedProfile = updatedReady.profile as {
      name?: string;
      tts?: { voice?: string; model?: string };
    };
    assert.equal(updatedProfile.name, 'Kitchen 2');
    assert.equal(updatedProfile.tts?.voice, 'kitchen-voice-2');
    assert.equal(updatedProfile.tts?.model, 'kitchen-model-2');
    assert.equal(captured[2]?.tts.voice, 'kitchen-voice-2');
    assert.equal(captured[2]?.tts.model, 'kitchen-model-2');
    assert.equal(host.sessions.list().length, 1);
    assert.equal(host.sessions.list()[0]?.profileName, 'Kitchen 2');
    assert.equal(host.sessions.list()[0]?.ttsOutput, 'hub');
    assert.equal(client.closeCalls, 0);
    assert.equal(client.terminateCalls, 0);
  } finally {
    host.close();
  }
});
