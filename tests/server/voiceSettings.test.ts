import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_PROVIDER_CATALOG,
  normalizeVoiceSettings,
  toPublicVoiceSettings,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import type { IProviderHealth, IVoiceProviders, TVoiceProvidersFactory } from '@server/modules/voice/providers.ts';
import { createVoiceSettings, type IVoiceSettingsBackend } from '@server/modules/voice/settings.ts';
import { createVoiceSettingsRouter, testHealth } from '@server/modules/voice/settingsRoutes.ts';

test('normalizeVoiceSettings merges defaults and clamps numeric ranges', () => {
  const defaults = normalizeVoiceSettings({});
  assert.equal(defaults.tts.output, 'hub');
  assert.equal(defaults.asr.provider, 'sherpa');
  assert.equal(defaults.asr.customWords, '');
  assert.equal(defaults.asr.replacements, '');
  assert.equal(defaults.tts.sampleRate, 22050);
  assert.equal(defaults.llm.toolsEnabled, true);
  assert.equal(defaults.llm.topP, 1);
  assert.equal(defaults.llm.maxTokens, 0);
  assert.equal(defaults.llm.numCtx, 0);
  assert.equal(defaults.llm.keepAlive, '');
  assert.equal(defaults.llm.extraHeaders, '');
  assert.equal(defaults.llm.extraBody, '');
  assert.equal(defaults.vad.silenceMs, 900);
  assert.equal(defaults.historyTurns, 6);

  const legacy = normalizeVoiceSettings({
    llm: {
      provider: 'openai',
      url: 'http://legacy',
      model: 'legacy-model',
      apiKey: '',
      systemPrompt: 'legacy prompt',
      temperature: 0.1,
      toolsEnabled: false,
    },
  });
  assert.equal(legacy.llm.topP, 1);
  assert.equal(legacy.llm.maxTokens, 0);
  assert.equal(legacy.llm.numCtx, 0);
  assert.equal(legacy.llm.keepAlive, '');
  assert.equal(legacy.llm.extraHeaders, '');
  assert.equal(legacy.llm.extraBody, '');
  assert.equal(legacy.llm.toolsEnabled, false);

  const clamped = normalizeVoiceSettings({
    asr: { provider: 'bad', sampleRate: 1 },
    tts: { provider: 'bad', sampleRate: 1000, output: 'bad' },
    llm: { provider: 'bad', temperature: 99 },
    vad: { silenceMs: 1, maxUtteranceMs: 999999, threshold: 0 },
    historyTurns: 100,
  });
  assert.equal(clamped.asr.provider, 'sherpa');
  assert.equal(clamped.tts.provider, 'sherpa');
  assert.equal(clamped.tts.output, 'hub');
  assert.equal(clamped.llm.provider, 'openai');
  assert.equal(clamped.tts.sampleRate, 8000);
  assert.equal(clamped.llm.temperature, 2);
  assert.equal(clamped.vad.silenceMs, 200);
  assert.equal(clamped.vad.maxUtteranceMs, 60000);
  assert.equal(clamped.vad.threshold, 1);
  assert.equal(clamped.historyTurns, 20);

  const high = normalizeVoiceSettings({
    tts: { sampleRate: 99999 },
    vad: { silenceMs: 99999 },
    historyTurns: -5,
    llm: { temperature: -3, topP: 9, maxTokens: 999999, numCtx: -10 },
  });
  assert.equal(high.tts.sampleRate, 48000);
  assert.equal(high.vad.silenceMs, 5000);
  assert.equal(high.historyTurns, 0);
  assert.equal(high.llm.temperature, 0);
  assert.equal(high.llm.topP, 1);
  assert.equal(high.llm.maxTokens, 32768);
  assert.equal(high.llm.numCtx, 0);
  assert.equal(high.asr.url, DEFAULT_VOICE_SETTINGS.asr.url);

  const low = normalizeVoiceSettings({ llm: { topP: -1, numCtx: 999999 } });
  assert.equal(low.llm.topP, 0);
  assert.equal(low.llm.numCtx, 262144);

  const invalidJson = normalizeVoiceSettings({
    llm: { extraHeaders: '{bad', extraBody: '[1,2]' },
  });
  assert.equal(invalidJson.llm.extraHeaders, '');
  assert.equal(invalidJson.llm.extraBody, '');

  const invalidKeepAlive = normalizeVoiceSettings({ llm: { keepAlive: 'forever' } });
  assert.equal(invalidKeepAlive.llm.keepAlive, '');
  const validKeepAlive = normalizeVoiceSettings({ llm: { keepAlive: '-1' } });
  assert.equal(validKeepAlive.llm.keepAlive, '-1');
  const fallbackKeepAlive = normalizeVoiceSettings({ llm: { keepAlive: 'bad' } }, validKeepAlive);
  assert.equal(fallbackKeepAlive.llm.keepAlive, '-1');
  assert.equal(normalizeVoiceSettings({ llm: { keepAlive: '500ms' } }).llm.keepAlive, '500ms');

  const legacyAsr = normalizeVoiceSettings({
    asr: { provider: 'sherpa', url: 'http://legacy-asr', model: 'm', language: 'ru', apiKey: '' },
  });
  assert.equal(legacyAsr.asr.customWords, '');
  assert.equal(legacyAsr.asr.replacements, '');

  const withDictionary = normalizeVoiceSettings({
    asr: { customWords: 'Vuesp, GigaEdge', replacements: 'usp = Vuesp' },
  });
  assert.equal(withDictionary.asr.customWords, 'Vuesp, GigaEdge');
  assert.equal(withDictionary.asr.replacements, 'usp = Vuesp');
  const partialAsr = normalizeVoiceSettings({ asr: { language: 'en' } }, withDictionary);
  assert.equal(partialAsr.asr.customWords, 'Vuesp, GigaEdge');
  assert.equal(partialAsr.asr.replacements, 'usp = Vuesp');
  assert.equal(partialAsr.asr.language, 'en');
  const autoAsr = normalizeVoiceSettings({ asr: { language: 'auto' } }, withDictionary);
  assert.equal(autoAsr.asr.language, 'auto');

  const truncatedDictionary = normalizeVoiceSettings({
    asr: { customWords: 'x'.repeat(25_000), replacements: 'y'.repeat(25_000) },
  });
  assert.equal(truncatedDictionary.asr.customWords.length, 20_000);
  assert.equal(truncatedDictionary.asr.replacements.length, 20_000);
});

test('toPublicVoiceSettings masks api keys and exposes hasApiKey flags', () => {
  const internal: IVoiceSettings = normalizeVoiceSettings({
    asr: { apiKey: 'asr-secret', customWords: 'Vuesp', replacements: 'usp = Vuesp' },
    tts: { apiKey: '' },
    llm: { apiKey: 'llm-secret' },
  });
  const publicSettings = toPublicVoiceSettings(internal);
  assert.equal(publicSettings.asr.apiKey, '');
  assert.equal(publicSettings.asr.hasApiKey, true);
  assert.equal(publicSettings.asr.customWords, 'Vuesp');
  assert.equal(publicSettings.asr.replacements, 'usp = Vuesp');
  assert.equal(publicSettings.tts.apiKey, '');
  assert.equal(publicSettings.tts.hasApiKey, false);
  assert.equal(publicSettings.llm.apiKey, '');
  assert.equal(publicSettings.llm.hasApiKey, true);
});

test('voice settings save keeps, replaces and clears api keys according to provider changes', () => {
  const stored: unknown[] = [];
  const backend: IVoiceSettingsBackend = {
    get<T>(_key: string, defaultValue?: T): T | undefined {
      const value = stored[stored.length - 1];
      return value === undefined ? defaultValue : value as T;
    },
    set: (_key, value) => {
      stored.push(value);
    },
  };
  const settings = createVoiceSettings({ store: backend });

  settings.save({ asr: { apiKey: 'asr-key' }, llm: { apiKey: 'llm-key' }, tts: { output: 'client' } });
  assert.equal(settings.get().tts.output, 'client');
  assert.equal(settings.get().asr.apiKey, 'asr-key');
  assert.equal(settings.getPublic().asr.hasApiKey, true);

  const persisted = stored[stored.length - 1] as Record<string, unknown>;
  assert.equal(JSON.stringify(persisted).includes('hasApiKey'), false);

  settings.save({ asr: { apiKey: '' }, llm: {} });
  assert.equal(settings.get().asr.apiKey, 'asr-key');
  assert.equal(settings.get().llm.apiKey, 'llm-key');

  settings.save({ asr: { apiKey: 'asr-key-2' } });
  assert.equal(settings.get().asr.apiKey, 'asr-key-2');

  settings.save({ asr: { apiKey: null } });
  assert.equal(settings.get().asr.apiKey, '');
  assert.equal(settings.getPublic().asr.hasApiKey, false);
  assert.equal(settings.get().llm.apiKey, 'llm-key');

  settings.save({ llm: { provider: 'openai', apiKey: 'should-not-be-used' } });
  assert.equal(settings.get().llm.apiKey, 'should-not-be-used');

  // Changing the provider with an empty/omitted key clears the saved key.
  settings.save({ asr: { provider: 'openai', apiKey: '' } });
  assert.equal(settings.get().asr.provider, 'openai');
  assert.equal(settings.get().asr.apiKey, '');
  settings.save({ asr: { provider: 'openai', apiKey: 'openai-key' } });
  settings.save({ asr: { provider: 'sherpa' } });
  assert.equal(settings.get().asr.provider, 'sherpa');
  assert.equal(settings.get().asr.apiKey, '');
});

const fakeProviders: TVoiceProvidersFactory = () => {
  const health = async (): Promise<IProviderHealth> => ({ ok: true, message: 'ok' });
  return {
    asr: { transcribe: async () => '', health },
    tts: { synthesize: async () => ({ sampleRate: 22050, pcm: Buffer.alloc(0) }), health },
    llm: {
      chat: async () => ({ content: '', toolCalls: [] }),
      health: async () => ({ ok: false, message: 'offline' }),
    },
    health: async () => ({
      asr: { ok: true, message: 'ok' },
      tts: { ok: true, message: 'ok' },
      llm: { ok: false, message: 'offline' },
    }),
  } satisfies IVoiceProviders;
};

const startSettingsApi = async () => {
  const settings = createVoiceSettings();
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice/settings', createVoiceSettingsRouter({ settings, providers: fakeProviders }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/voice/settings`,
    settings,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => (error ? reject(error) : resolve()));
    }),
  };
};

test('voice settings router serves catalog, saves settings and validates input', async () => {
  const api = await startSettingsApi();
  try {
    const initial = await fetch(api.url);
    assert.equal(initial.status, 200);
    const initialBody = await initial.json() as {
      settings: IVoiceSettings;
      catalog: typeof VOICE_PROVIDER_CATALOG;
      mode?: unknown;
    };
    assert.equal(initialBody.mode, undefined);
    assert.equal(initialBody.settings.asr.apiKey, '');
    assert.equal(initialBody.settings.tts.output, 'hub');
    assert.equal('modes' in initialBody.catalog, false);

    const direct = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        asr: { provider: 'sherpa', url: 'http://127.0.0.1:9999', model: 'm', apiKey: 'secret' },
        tts: { output: 'none' },
        vad: { silenceMs: 500 },
      }),
    });
    assert.equal(direct.status, 200);
    const directBody = await direct.json() as { settings: IVoiceSettings };
    assert.equal(directBody.settings.tts.output, 'none');
    assert.equal(directBody.settings.asr.url, 'http://127.0.0.1:9999');
    assert.equal(directBody.settings.asr.apiKey, '');
    assert.equal(directBody.settings.asr.hasApiKey, true);
    assert.equal(directBody.settings.vad.silenceMs, 500);

    const wrapped = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { tts: { voice: 'irina', output: 'client' } } }),
    });
    assert.equal(wrapped.status, 200);
    const wrappedBody = await wrapped.json() as { settings: IVoiceSettings };
    assert.equal(wrappedBody.settings.tts.voice, 'irina');
    assert.equal(wrappedBody.settings.tts.output, 'client');
    assert.equal(wrappedBody.settings.asr.hasApiKey, true);

    const cleared = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { asr: { apiKey: null } } }),
    });
    assert.equal(cleared.status, 200);
    const clearedBody = await cleared.json() as { settings: IVoiceSettings };
    assert.equal(clearedBody.settings.asr.apiKey, '');
    assert.equal(clearedBody.settings.asr.hasApiKey, false);

    const invalidOutput = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tts: { output: 'nope' } }),
    });
    assert.equal(invalidOutput.status, 400);
    assert.ok((await invalidOutput.json() as { error: string }).error);

    const invalidProvider = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ asr: { provider: 'nope' } }),
    });
    assert.equal(invalidProvider.status, 400);

    const invalidBody = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify([1, 2, 3]),
    });
    assert.equal(invalidBody.status, 400);

    const invalidHeaders = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ llm: { extraHeaders: '{bad' } }),
    });
    assert.equal(invalidHeaders.status, 400);

    const nonStringHeader = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ llm: { extraHeaders: '{"X-Test": 1}' } }),
    });
    assert.equal(nonStringHeader.status, 400);

    const invalidExtraBody = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ llm: { extraBody: '[1, 2]' } }),
    });
    assert.equal(invalidExtraBody.status, 400);

    const invalidKeepAlive = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ llm: { keepAlive: 'forever' } }),
    });
    assert.equal(invalidKeepAlive.status, 400);
    const invalidKeepAliveBody = await invalidKeepAlive.json() as { error: string };
    assert.match(invalidKeepAliveBody.error, /keepAlive/);

    const invalidDictionary = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ asr: { customWords: 42 } }),
    });
    assert.equal(invalidDictionary.status, 400);

    const tooLongDictionary = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ asr: { replacements: 'x'.repeat(20_001) } }),
    });
    assert.equal(tooLongDictionary.status, 400);

    const dictionarySettings = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        asr: { customWords: 'Vuesp, GigaEdge', replacements: 'usp = Vuesp' },
      }),
    });
    assert.equal(dictionarySettings.status, 200);
    const dictionaryBody = await dictionarySettings.json() as { settings: IVoiceSettings };
    assert.equal(dictionaryBody.settings.asr.customWords, 'Vuesp, GigaEdge');
    assert.equal(dictionaryBody.settings.asr.replacements, 'usp = Vuesp');

    const gigaSettings = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        tts: {
          provider: 'gigaedge',
          url: 'http://127.0.0.1:8765',
          model: 'gigaedge-ru',
          voice: 'ru-giga-f01',
          sampleRate: 24000,
        },
      }),
    });
    assert.equal(gigaSettings.status, 200);
    const gigaBody = await gigaSettings.json() as { settings: IVoiceSettings };
    assert.equal(gigaBody.settings.tts.provider, 'gigaedge');
    assert.equal(gigaBody.settings.tts.model, 'gigaedge-ru');
    assert.equal(gigaBody.settings.tts.voice, 'ru-giga-f01');
    assert.equal(gigaBody.settings.tts.sampleRate, 24000);

    const ollamaSettings = await fetch(api.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        llm: {
          provider: 'ollama',
          url: 'http://127.0.0.1:11434',
          model: 'qwen2.5:7b-instruct',
          topP: 0.8,
          maxTokens: 512,
          numCtx: 4096,
          keepAlive: '5m',
          extraHeaders: '{"X-Test":"1"}',
          extraBody: '{"seed":42}',
        },
      }),
    });
    assert.equal(ollamaSettings.status, 200);
    const ollamaBody = await ollamaSettings.json() as { settings: IVoiceSettings };
    assert.equal(ollamaBody.settings.llm.provider, 'ollama');
    assert.equal(ollamaBody.settings.llm.topP, 0.8);
    assert.equal(ollamaBody.settings.llm.maxTokens, 512);
    assert.equal(ollamaBody.settings.llm.numCtx, 4096);
    assert.equal(ollamaBody.settings.llm.keepAlive, '5m');
    assert.equal(ollamaBody.settings.llm.extraHeaders, '{"X-Test":"1"}');
    assert.equal(ollamaBody.settings.llm.extraBody, '{"seed":42}');

    const health = await fetch(`${api.url}/test`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(health.status, 200);
    const healthBody = await health.json() as {
      results: { asr: IProviderHealth; tts: IProviderHealth; llm: IProviderHealth };
    };
    assert.equal(healthBody.results.asr.ok, true);
    assert.equal(healthBody.results.tts.ok, true);
    assert.equal(healthBody.results.llm.ok, false);
    assert.equal(healthBody.results.llm.message, 'offline');
  } finally {
    await api.close();
  }
});

test('voice settings router notifies onChange only after a successful PUT', async () => {
  const settings = createVoiceSettings();
  let onChangeCalls = 0;
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice/settings', createVoiceSettingsRouter({
    settings,
    providers: fakeProviders,
    onChange: () => {
      onChangeCalls += 1;
    },
  }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  const url = `http://127.0.0.1:${address.port}/api/v1/voice/settings`;
  try {
    const getResponse = await fetch(url);
    assert.equal(getResponse.status, 200);
    assert.equal(onChangeCalls, 0);

    const invalid = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tts: { output: 'loud' } }),
    });
    assert.equal(invalid.status, 400);
    assert.equal(onChangeCalls, 0);

    const valid = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ tts: { voice: 'irina' } }),
    });
    assert.equal(valid.status, 200);
    assert.equal(onChangeCalls, 1);
    assert.equal(settings.get().tts.voice, 'irina');

    const wrapped = await fetch(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settings: { llm: { model: 'qwen-reload' } } }),
    });
    assert.equal(wrapped.status, 200);
    assert.equal(onChangeCalls, 2);
    assert.equal(settings.get().llm.model, 'qwen-reload');
  } finally {
    await new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  }
});

test('testHealth aborts the underlying health check on timeout', async () => {
  let aborted = false;
  const factory: TVoiceProvidersFactory = () => {
    const hangingHealth = (signal?: AbortSignal): Promise<IProviderHealth> => new Promise(resolve => {
      signal?.addEventListener('abort', () => {
        aborted = true;
        resolve({ ok: false, message: 'aborted' });
      }, { once: true });
    });
    return {
      asr: { transcribe: async () => '', health: hangingHealth },
      tts: {
        synthesize: async () => ({ sampleRate: 22_050, pcm: Buffer.alloc(0) }),
        health: hangingHealth,
      },
      llm: { chat: async () => ({ content: '', toolCalls: [] }), health: hangingHealth },
      health: signal => Promise.all([
        hangingHealth(signal),
        hangingHealth(signal),
        hangingHealth(signal),
      ]).then(([asr, tts, llm]) => ({ asr, tts, llm })),
    } satisfies IVoiceProviders;
  };
  const results = await testHealth(factory, createVoiceSettings().get(), 60);
  assert.equal(results.asr.ok, false);
  assert.equal(results.asr.message, 'Health check timed out');
  assert.equal(aborted, true);
});

test('voice settings test endpoint merges form overrides with saved settings', async () => {
  const settings = createVoiceSettings();
  settings.save({
    asr: { provider: 'sherpa', url: 'http://saved-asr', model: 'saved-asr-model', language: 'ru', apiKey: 'asr-key' },
    tts: { provider: 'sherpa', url: 'http://saved-tts', model: 'saved-tts-model', voice: 'v', apiKey: 'tts-key' },
    llm: { url: 'http://saved-llm', model: 'saved-llm-model', apiKey: 'llm-key' },
  });
  let seen: IVoiceSettings | null = null;
  const readSeen = (): IVoiceSettings => {
    if (!seen) throw new Error('Providers factory was not called');
    return seen;
  };
  const factory: TVoiceProvidersFactory = current => {
    seen = current;
    const health = async (): Promise<IProviderHealth> => ({ ok: true });
    return {
      asr: { transcribe: async () => '', health },
      tts: { synthesize: async () => ({ sampleRate: 22_050, pcm: Buffer.alloc(0) }), health },
      llm: { chat: async () => ({ content: '', toolCalls: [] }), health },
      health: async () => ({ asr: { ok: true }, tts: { ok: true }, llm: { ok: true } }),
    } satisfies IVoiceProviders;
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice/settings', createVoiceSettingsRouter({ settings, providers: factory }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  const url = `http://127.0.0.1:${address.port}/api/v1/voice/settings/test`;
  try {
    const overridden = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        llm: { url: 'http://form-llm', model: 'form-llm-model', apiKey: '' },
        asr: {
          provider: 'openai',
          url: 'http://form-asr',
          model: 'form-asr-model',
          customWords: 'Vuesp',
          replacements: 'usp = Vuesp',
        },
        tts: { model: 'form-tts-model', apiKey: 'new-tts-key' },
      }),
    });
    assert.equal(overridden.status, 200);
    assert.equal(readSeen().llm.url, 'http://form-llm');
    assert.equal(readSeen().llm.model, 'form-llm-model');
    assert.equal(readSeen().llm.apiKey, 'llm-key');
    assert.equal(readSeen().asr.provider, 'openai');
    assert.equal(readSeen().asr.url, 'http://form-asr');
    assert.equal(readSeen().asr.apiKey, '');
    assert.equal(readSeen().asr.customWords, 'Vuesp');
    assert.equal(readSeen().asr.replacements, 'usp = Vuesp');
    assert.equal(readSeen().tts.model, 'form-tts-model');
    assert.equal(readSeen().tts.apiKey, 'new-tts-key');
    assert.equal(settings.get().llm.url, 'http://saved-llm');
    assert.equal(settings.get().asr.provider, 'sherpa');
    assert.equal(settings.get().tts.apiKey, 'tts-key');

    const empty = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(empty.status, 200);
    assert.equal(readSeen().llm.url, 'http://saved-llm');
    assert.equal(readSeen().llm.apiKey, 'llm-key');
    assert.equal(readSeen().asr.provider, 'sherpa');
    assert.equal(readSeen().asr.apiKey, 'asr-key');
  } finally {
    await new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  }
});
