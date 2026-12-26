import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { test } from 'node:test';

import type {
  IAsrProvider,
  ILlmProvider,
  ITtsProvider,
  IVoiceProviders,
  TVoiceProvidersFactory,
} from '@server/modules/voice/providers.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';
import { createVoiceLabRouter } from '@server/modules/voice/labRoutes.ts';
import {
  createJsonBodyParser,
  isInvalidJsonError,
  isPayloadTooLargeError,
} from '@server/app/server.ts';
import type { IVoiceSettings } from '@root/shared/voiceSettings.ts';

interface ILabState {
  lastSettings: IVoiceSettings | null;
  ttsTexts: string[];
  ttsShouldFail: boolean;
  asrShouldFail: boolean;
  llmModelsFail: boolean;
  asrCalls: Array<{ bytes: number; sampleRate: number }>;
}

const createLabApi = async () => {
  const settings = createVoiceSettings();
  settings.save({
    tts: {
      provider: 'sherpa',
      url: 'http://saved-tts',
      model: 'saved-tts-model',
      voice: 'saved-voice',
      sampleRate: 22050,
      apiKey: 'saved-tts-key',
    },
    asr: {
      provider: 'sherpa',
      url: 'http://saved-asr',
      model: 'saved-asr-model',
      language: 'ru',
      apiKey: 'saved-asr-key',
    },
    llm: {
      provider: 'openai',
      url: 'http://saved-llm',
      model: 'saved-llm-model',
      apiKey: 'saved-llm-key',
    },
  });

  const state: ILabState = {
    lastSettings: null,
    ttsTexts: [],
    ttsShouldFail: false,
    asrShouldFail: false,
    llmModelsFail: false,
    asrCalls: [],
  };

  const providers: TVoiceProvidersFactory = current => {
    state.lastSettings = current;
    const tts: ITtsProvider = {
      synthesize: async text => {
        state.ttsTexts.push(text);
        if (state.ttsShouldFail) throw new Error('tts exploded');
        return { sampleRate: current.tts.sampleRate, pcm: Buffer.from([1, 0, 2, 0]) };
      },
    };
    const asr: IAsrProvider = {
      transcribe: async (pcm, sampleRate) => {
        state.asrCalls.push({ bytes: pcm.length, sampleRate });
        if (state.asrShouldFail) throw new Error('asr exploded');
        return 'распознанный текст';
      },
    };
    const llm: ILlmProvider = {
      chat: async () => ({ content: '', toolCalls: [] }),
      listModels: async () => {
        if (state.llmModelsFail) throw new Error('models failed');
        return ['qwen2.5:7b-instruct', 'qwen3:8b'];
      },
    };
    return {
      asr,
      tts,
      llm,
      health: async () => ({
        asr: { ok: true },
        tts: { ok: true },
        llm: { ok: true },
      }),
    } satisfies IVoiceProviders;
  };

  const app = express();
  app.use(createJsonBodyParser());
  app.use('/api/v1/voice/lab', createVoiceLabRouter({ settings, providers }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  const baseUrl = `http://127.0.0.1:${address.port}/api/v1/voice/lab`;
  return {
    baseUrl,
    settings,
    state,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => (error ? reject(error) : resolve()));
    }),
  };
};

const postJson = (url: string, body: unknown) => fetch(url, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

test('voice lab TTS returns WAV, applies overrides and handles api key rules', async () => {
  const api = await createLabApi();
  try {
    const changed = await postJson(`${api.baseUrl}/tts`, {
      text: 'Привет',
      provider: 'openai',
      url: 'http://override-tts',
      model: 'tts-1',
      voice: 'alloy',
      sampleRate: 24000,
    });
    assert.equal(changed.status, 200);
    assert.equal(changed.headers.get('content-type'), 'audio/wav');
    assert.equal(changed.headers.get('cache-control'), 'no-store');
    assert.equal(changed.headers.get('x-sample-rate'), '24000');
    const wav = Buffer.from(await changed.arrayBuffer());
    assert.equal(wav.length, 48);
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE');
    assert.equal(wav.readUInt32LE(24), 24000);
    assert.deepEqual([...wav.subarray(44)], [1, 0, 2, 0]);
    assert.deepEqual(api.state.ttsTexts, ['Привет']);
    assert.equal(api.state.lastSettings?.tts.provider, 'openai');
    assert.equal(api.state.lastSettings?.tts.url, 'http://override-tts');
    assert.equal(api.state.lastSettings?.tts.model, 'tts-1');
    assert.equal(api.state.lastSettings?.tts.voice, 'alloy');
    assert.equal(api.state.lastSettings?.tts.sampleRate, 24000);
    // Provider changed: saved key from another provider must not leak.
    assert.equal(api.state.lastSettings?.tts.apiKey, '');

    const sameProvider = await postJson(`${api.baseUrl}/tts`, {
      text: 'Второй',
      model: 'override-model',
      voice: 'irina',
    });
    assert.equal(sameProvider.status, 200);
    assert.equal(api.state.lastSettings?.tts.provider, 'sherpa');
    assert.equal(api.state.lastSettings?.tts.model, 'override-model');
    assert.equal(api.state.lastSettings?.tts.voice, 'irina');
    assert.equal(api.state.lastSettings?.tts.apiKey, 'saved-tts-key');
    const unsavedKey = await postJson(`${api.baseUrl}/tts`, {
      text: 'Третий',
      provider: 'openai',
      url: 'http://override-tts',
      model: 'tts-1',
      voice: 'alloy',
      apiKey: 'unsaved-tts-key',
    });
    assert.equal(unsavedKey.status, 200);
    assert.equal(api.state.lastSettings?.tts.apiKey, 'unsaved-tts-key');
    assert.equal(api.settings.get().tts.apiKey, 'saved-tts-key');

    const emptyKeyChangedProvider = await postJson(`${api.baseUrl}/tts`, {
      text: 'Четвёртый',
      provider: 'openai',
      url: 'http://override-tts',
      model: 'tts-1',
      voice: 'alloy',
      apiKey: '',
    });
    assert.equal(emptyKeyChangedProvider.status, 200);
    assert.equal(api.state.lastSettings?.tts.apiKey, '');

    const giga = await postJson(`${api.baseUrl}/tts`, {
      text: 'Гига',
      provider: 'gigaedge',
      url: 'http://127.0.0.1:8765',
      model: 'gigaedge-ru',
      voice: 'ru-giga-f01',
      sampleRate: 24000,
    });
    assert.equal(giga.status, 200);
    assert.equal(giga.headers.get('x-sample-rate'), '24000');
    assert.equal(api.state.lastSettings?.tts.provider, 'gigaedge');
    assert.equal(api.state.lastSettings?.tts.model, 'gigaedge-ru');
    assert.equal(api.state.lastSettings?.tts.voice, 'ru-giga-f01');
    assert.equal(api.state.lastSettings?.tts.sampleRate, 24000);
    assert.equal(api.state.lastSettings?.tts.apiKey, '');

    // Saved settings stay untouched by temporary overrides.
    assert.equal(api.settings.get().tts.url, 'http://saved-tts');
    assert.equal(api.settings.get().tts.model, 'saved-tts-model');

    const emptyText = await postJson(`${api.baseUrl}/tts`, { text: '   ' });
    assert.equal(emptyText.status, 400);
    assert.ok((await emptyText.json() as { error: string }).error);

    const tooLong = await postJson(`${api.baseUrl}/tts`, { text: 'a'.repeat(4001) });
    assert.equal(tooLong.status, 400);

    const badProvider = await postJson(`${api.baseUrl}/tts`, { text: 'x', provider: 'other' });
    assert.equal(badProvider.status, 400);

    const badRate = await postJson(`${api.baseUrl}/tts`, { text: 'x', sampleRate: 1000 });
    assert.equal(badRate.status, 400);

    const emptyUrl = await postJson(`${api.baseUrl}/tts`, { text: 'x', url: '   ' });
    assert.equal(emptyUrl.status, 400);

    api.state.ttsShouldFail = true;
    const failed = await postJson(`${api.baseUrl}/tts`, { text: 'x' });
    assert.equal(failed.status, 502);
    const failedBody = await failed.json() as { error: string };
    assert.equal(failedBody.error, 'tts exploded');
  } finally {
    await api.close();
  }
});

test('voice lab TTS maps provider timeouts to 504', async () => {
  const api = await createLabApi();
  try {
    api.state.ttsShouldFail = true;
    // Mutate the fake provider behavior through the error message by wrapping the factory.
    const app = express();
    app.use(express.json());
    const timeoutSettings = createVoiceSettings();
    timeoutSettings.save({ tts: { provider: 'sherpa', url: 'http://x', model: 'm', voice: 'v' } });
    const timeoutFactory: TVoiceProvidersFactory = () => ({
      asr: { transcribe: async () => '' },
      tts: {
        synthesize: async () => {
          throw new Error('Provider request timed out after 30000ms');
        },
      },
      llm: { chat: async () => ({ content: '', toolCalls: [] }) },
      health: async () => ({ asr: { ok: true }, tts: { ok: true }, llm: { ok: true } }),
    });
    app.use('/api/v1/voice/lab', createVoiceLabRouter({ settings: timeoutSettings, providers: timeoutFactory }));
    const server = createServer(app);
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
    try {
      const response = await postJson(`http://127.0.0.1:${address.port}/api/v1/voice/lab/tts`, { text: 'x' });
      assert.equal(response.status, 504);
      assert.match((await response.json() as { error: string }).error, /timed out/);
    } finally {
      await new Promise<void>(resolve => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      });
    }
  } finally {
    await api.close();
  }
});

test('voice lab ASR decodes base64 PCM, applies overrides and handles errors', async () => {
  const api = await createLabApi();
  try {
    const pcmBase64 = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]).toString('base64');
    const response = await postJson(`${api.baseUrl}/asr`, {
      pcmBase64,
      sampleRate: 22050,
      language: 'en',
      provider: 'openai',
      url: 'http://override-asr',
      model: 'whisper-1',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { text: 'распознанный текст' });
    assert.deepEqual(api.state.asrCalls, [{ bytes: 8, sampleRate: 22050 }]);
    assert.equal(api.state.lastSettings?.asr.provider, 'openai');
    assert.equal(api.state.lastSettings?.asr.url, 'http://override-asr');
    assert.equal(api.state.lastSettings?.asr.model, 'whisper-1');
    assert.equal(api.state.lastSettings?.asr.language, 'en');
    assert.equal(api.state.lastSettings?.asr.apiKey, '');

    const sameProvider = await postJson(`${api.baseUrl}/asr`, { pcmBase64 });
    assert.equal(sameProvider.status, 200);
    assert.equal(api.state.lastSettings?.asr.provider, 'sherpa');
    assert.equal(api.state.lastSettings?.asr.apiKey, 'saved-asr-key');
    assert.equal(api.state.asrCalls[1]?.sampleRate, 16000);
    assert.equal(api.settings.get().asr.url, 'http://saved-asr');

    const dictionary = await postJson(`${api.baseUrl}/asr`, {
      pcmBase64,
      customWords: 'Vuesp, GigaEdge',
      replacements: 'usp = Vuesp',
    });
    assert.equal(dictionary.status, 200);
    assert.equal(api.state.lastSettings?.asr.customWords, 'Vuesp, GigaEdge');
    assert.equal(api.state.lastSettings?.asr.replacements, 'usp = Vuesp');

    const unsavedKey = await postJson(`${api.baseUrl}/asr`, {
      pcmBase64,
      provider: 'openai',
      url: 'http://override-asr',
      model: 'whisper-1',
      apiKey: 'unsaved-asr-key',
    });
    assert.equal(unsavedKey.status, 200);
    assert.equal(api.state.lastSettings?.asr.apiKey, 'unsaved-asr-key');
    assert.equal(api.settings.get().asr.apiKey, 'saved-asr-key');

    const largePcm = Buffer.alloc(120_000, 1);
    const largeResponse = await postJson(`${api.baseUrl}/asr`, {
      pcmBase64: largePcm.toString('base64'),
    });
    assert.equal(largeResponse.status, 200);
    assert.deepEqual(await largeResponse.json(), { text: 'распознанный текст' });
    assert.equal(api.state.asrCalls[api.state.asrCalls.length - 1]?.bytes, 120_000);

    const invalidBase64 = await postJson(`${api.baseUrl}/asr`, { pcmBase64: '%%%' });
    assert.equal(invalidBase64.status, 400);
    const emptyPcm = await postJson(`${api.baseUrl}/asr`, { pcmBase64: '' });
    assert.equal(emptyPcm.status, 400);
    const oddPcm = await postJson(`${api.baseUrl}/asr`, { pcmBase64: Buffer.from([1]).toString('base64') });
    assert.equal(oddPcm.status, 400);
    const badRate = await postJson(`${api.baseUrl}/asr`, { pcmBase64, sampleRate: 48001 });
    assert.equal(badRate.status, 400);
    const badProvider = await postJson(`${api.baseUrl}/asr`, { pcmBase64, provider: 'nope' });
    assert.equal(badProvider.status, 400);
    const badDictionary = await postJson(`${api.baseUrl}/asr`, { pcmBase64, customWords: 42 });
    assert.equal(badDictionary.status, 400);

    api.state.asrShouldFail = true;
    const failed = await postJson(`${api.baseUrl}/asr`, { pcmBase64 });
    assert.equal(failed.status, 502);
    assert.equal((await failed.json() as { error: string }).error, 'asr exploded');
  } finally {
    await api.close();
  }
});

test('JSON body parser allows large voice lab payloads and maps oversized requests to 413', async () => {
  const app = express();
  app.use(createJsonBodyParser());
  app.post('/api/v1/voice/lab/echo', (request: Request, response: Response) => {
    const data = typeof request.body?.data === 'string' ? request.body.data : '';
    response.json({ length: data.length });
  });
  app.post('/api/v1/echo', (request: Request, response: Response) => {
    const data = typeof request.body?.data === 'string' ? request.body.data : '';
    response.json({ length: data.length });
  });
  app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
    if (isInvalidJsonError(error)) {
      response.status(400).json({ error: 'Invalid JSON' });
      return;
    }
    if (isPayloadTooLargeError(error)) {
      response.status(413).json({ error: 'Payload too large' });
      return;
    }
    response.status(500).json({ error: 'Internal server error' });
  });
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  const base = `http://127.0.0.1:${address.port}`;
  const big = 'a'.repeat(200_000);
  try {
    const lab = await postJson(`${base}/api/v1/voice/lab/echo`, { data: big });
    assert.equal(lab.status, 200);
    assert.deepEqual(await lab.json(), { length: big.length });

    const regular = await postJson(`${base}/api/v1/echo`, { data: big });
    assert.equal(regular.status, 413);
    assert.deepEqual(await regular.json(), { error: 'Payload too large' });

    const malformed = await fetch(`${base}/api/v1/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"broken"',
    });
    assert.equal(malformed.status, 400);
    assert.deepEqual(await malformed.json(), { error: 'Invalid JSON' });
  } finally {
    await new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  }
});

test('voice lab LLM models endpoint lists models with overrides and api key rules', async () => {
  const api = await createLabApi();
  try {
    const sameProvider = await postJson(`${api.baseUrl}/llm/models`, {
      url: 'http://override-llm',
    });
    assert.equal(sameProvider.status, 200);
    assert.deepEqual(await sameProvider.json(), { models: ['qwen2.5:7b-instruct', 'qwen3:8b'] });
    assert.equal(api.state.lastSettings?.llm.provider, 'openai');
    assert.equal(api.state.lastSettings?.llm.url, 'http://override-llm');
    assert.equal(api.state.lastSettings?.llm.apiKey, 'saved-llm-key');

    const changedProvider = await postJson(`${api.baseUrl}/llm/models`, {
      provider: 'ollama',
      url: 'http://127.0.0.1:11434',
      model: 'qwen2.5:7b-instruct',
      extraHeaders: '{"X-Test":"1"}',
    });
    assert.equal(changedProvider.status, 200);
    assert.equal(api.state.lastSettings?.llm.provider, 'ollama');
    assert.equal(api.state.lastSettings?.llm.url, 'http://127.0.0.1:11434');
    assert.equal(api.state.lastSettings?.llm.model, 'qwen2.5:7b-instruct');
    assert.equal(api.state.lastSettings?.llm.extraHeaders, '{"X-Test":"1"}');
    assert.equal(api.state.lastSettings?.llm.apiKey, '');
    assert.equal(api.settings.get().llm.apiKey, 'saved-llm-key');
    assert.equal(api.settings.get().llm.url, 'http://saved-llm');

    const withKey = await postJson(`${api.baseUrl}/llm/models`, {
      provider: 'ollama',
      url: 'http://127.0.0.1:11434',
      apiKey: 'form-key',
      extraHeaders: '',
    });
    assert.equal(withKey.status, 200);
    assert.equal(api.state.lastSettings?.llm.apiKey, 'form-key');

    const badProvider = await postJson(`${api.baseUrl}/llm/models`, { provider: 'other' });
    assert.equal(badProvider.status, 400);
    const badHeaders = await postJson(`${api.baseUrl}/llm/models`, { extraHeaders: '{bad' });
    assert.equal(badHeaders.status, 400);

    api.state.llmModelsFail = true;
    const failed = await postJson(`${api.baseUrl}/llm/models`, {});
    assert.equal(failed.status, 502);
    assert.equal((await failed.json() as { error: string }).error, 'models failed');
  } finally {
    await api.close();
  }
});

test('voice lab ASR models endpoint lists sherpa and openai models with overrides', async () => {
  const requests: Array<{ url?: string; authorization?: string }> = [];
  const modelServer = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    const sendJson = (status: number, payload: unknown) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(payload));
    };
    if (request.url === '/health') {
      sendJson(200, { ok: true, asr: { availableModels: ['model-a', 'model-b'], models: ['ignored'] } });
      return;
    }
    if (request.url === '/fallback/health') {
      sendJson(200, { ok: true, asr: { models: ['legacy-model'] } });
      return;
    }
    if (request.url === '/bad/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('not json');
      return;
    }
    if (request.url === '/fail/health') {
      sendJson(500, { error: 'boom' });
      return;
    }
    if (request.url === '/v1/models') {
      sendJson(200, { data: [{ id: 'whisper-1' }, { id: 'whisper-large-v3-turbo' }] });
      return;
    }
    if (request.url === '/nope/models') {
      sendJson(404, { error: 'not found' });
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    modelServer.once('error', reject);
    modelServer.listen(0, '127.0.0.1', resolve);
  });
  const modelAddress = modelServer.address();
  if (!modelAddress || typeof modelAddress === 'string') throw new Error('Model server failed to bind');
  const modelBase = `http://127.0.0.1:${modelAddress.port}`;

  const api = await createLabApi();
  try {
    const sherpa = await postJson(`${api.baseUrl}/asr/models`, { provider: 'sherpa', url: modelBase });
    assert.equal(sherpa.status, 200);
    assert.deepEqual(await sherpa.json(), { models: ['model-a', 'model-b'] });
    assert.equal(requests[requests.length - 1]?.url, '/health');

    const fallback = await postJson(`${api.baseUrl}/asr/models`, { url: `${modelBase}/fallback` });
    assert.equal(fallback.status, 200);
    assert.deepEqual(await fallback.json(), { models: ['legacy-model'] });

    const badJson = await postJson(`${api.baseUrl}/asr/models`, { url: `${modelBase}/bad` });
    assert.equal(badJson.status, 502);
    assert.ok((await badJson.json() as { error: string }).error);

    const failedHealth = await postJson(`${api.baseUrl}/asr/models`, { url: `${modelBase}/fail` });
    assert.equal(failedHealth.status, 502);

    const invalidBody = await postJson(`${api.baseUrl}/asr/models`, [1, 2]);
    assert.equal(invalidBody.status, 400);
    const badProvider = await postJson(`${api.baseUrl}/asr/models`, { provider: 'other' });
    assert.equal(badProvider.status, 400);
    const emptyUrl = await postJson(`${api.baseUrl}/asr/models`, { url: '   ' });
    assert.equal(emptyUrl.status, 400);

    const openaiWithKey = await postJson(`${api.baseUrl}/asr/models`, {
      provider: 'openai',
      url: `${modelBase}/v1`,
      apiKey: 'form-key',
    });
    assert.equal(openaiWithKey.status, 200);
    assert.deepEqual(await openaiWithKey.json(), { models: ['whisper-1', 'whisper-large-v3-turbo'] });
    assert.equal(requests[requests.length - 1]?.url, '/v1/models');
    assert.equal(requests[requests.length - 1]?.authorization, 'Bearer form-key');
    assert.equal(api.settings.get().asr.provider, 'sherpa');
    assert.equal(api.settings.get().asr.apiKey, 'saved-asr-key');

    // Provider changed without an apiKey: the saved sherpa key must not leak to openai.
    const openaiNoKey = await postJson(`${api.baseUrl}/asr/models`, {
      provider: 'openai',
      url: `${modelBase}/v1`,
    });
    assert.equal(openaiNoKey.status, 200);
    assert.equal(requests[requests.length - 1]?.authorization, undefined);

    api.settings.save({
      asr: {
        provider: 'openai',
        url: 'http://saved-openai',
        model: 'whisper-1',
        language: 'ru',
        apiKey: 'saved-openai-key',
      },
    });
    const sameProviderEmptyKey = await postJson(`${api.baseUrl}/asr/models`, {
      url: `${modelBase}/v1`,
      apiKey: '',
    });
    assert.equal(sameProviderEmptyKey.status, 200);
    assert.equal(requests[requests.length - 1]?.authorization, 'Bearer saved-openai-key');

    const sameProviderNullKey = await postJson(`${api.baseUrl}/asr/models`, {
      url: `${modelBase}/v1`,
      apiKey: null,
    });
    assert.equal(sameProviderNullKey.status, 200);
    assert.equal(requests[requests.length - 1]?.authorization, undefined);

    const openaiError = await postJson(`${api.baseUrl}/asr/models`, {
      provider: 'openai',
      url: `${modelBase}/nope`,
      apiKey: null,
    });
    assert.equal(openaiError.status, 502);
  } finally {
    await api.close();
    await new Promise<void>(resolve => {
      modelServer.closeAllConnections?.();
      modelServer.close(() => resolve());
    });
  }
});

test('voice lab ASR applies dictionary overrides through the provider', async () => {
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === '/transcribe') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ text: 'Turn on VSP now.' }));
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Sidecar failed to bind');
  const settings = createVoiceSettings();
  settings.save({
    asr: {
      provider: 'sherpa',
      url: `http://127.0.0.1:${address.port}`,
      model: 'test-model',
      language: 'ru',
    },
  });
  const app = express();
  app.use(createJsonBodyParser());
  app.use('/api/v1/voice/lab', createVoiceLabRouter({ settings }));
  const labServer = createServer(app);
  await new Promise<void>((resolve, reject) => {
    labServer.once('error', reject);
    labServer.listen(0, '127.0.0.1', resolve);
  });
  const labAddress = labServer.address();
  if (!labAddress || typeof labAddress === 'string') throw new Error('Lab server failed to bind');
  try {
    const response = await postJson(`http://127.0.0.1:${labAddress.port}/api/v1/voice/lab/asr`, {
      pcmBase64: Buffer.from([1, 0, 2, 0]).toString('base64'),
      customWords: 'Vuesp',
      replacements: '',
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { text: 'Turn on Vuesp now.' });
  } finally {
    await new Promise<void>(resolve => {
      labServer.closeAllConnections?.();
      labServer.close(() => resolve());
    });
    await new Promise<void>(resolve => {
      server.closeAllConnections?.();
      server.close(() => resolve());
    });
  }
});
