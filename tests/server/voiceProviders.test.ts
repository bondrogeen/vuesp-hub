import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders, type Server as HttpServer } from 'node:http';
import { test } from 'node:test';

import {
  limitTtsPcm,
  parseWav,
  requestBuffer,
  toMonoPcm16,
  createVoiceProviders,
} from '@server/modules/voice/providers.ts';
import { normalizeVoiceSettings } from '@root/shared/voiceSettings.ts';
import type {
  ILocalVoiceHealth,
  ILocalVoiceHealthPayload,
  ILocalVoiceRuntime,
  ILocalVoiceSynthesizeResult,
} from '@server/modules/voice/localRuntime.ts';

interface IFakeLocalVoiceOptions {
  transcribe?: (
    pcm: Buffer,
    sampleRate: number,
    language: string,
    model: string,
    signal?: AbortSignal,
  ) => Promise<string>;
  synthesize?: (
    text: string,
    model: string,
    voice: string,
    speed: number,
    signal?: AbortSignal,
  ) => Promise<ILocalVoiceSynthesizeResult>;
  health?: (payload?: ILocalVoiceHealthPayload, signal?: AbortSignal) => Promise<ILocalVoiceHealth>;
}

interface IFakeLocalVoice {
  runtime: ILocalVoiceRuntime;
  transcribeCalls: Array<{
    pcm: Buffer;
    sampleRate: number;
    language: string;
    model: string;
    signal?: AbortSignal;
  }>;
  synthesizeCalls: Array<{
    text: string;
    model: string;
    voice: string;
    speed: number;
    signal?: AbortSignal;
  }>;
  healthCalls: Array<{ payload?: ILocalVoiceHealthPayload; signal?: AbortSignal }>;
  shutdownCalls: number;
}

const createFakeLocalVoice = (options: IFakeLocalVoiceOptions = {}): IFakeLocalVoice => {
  const transcribeCalls: IFakeLocalVoice['transcribeCalls'] = [];
  const synthesizeCalls: IFakeLocalVoice['synthesizeCalls'] = [];
  const healthCalls: IFakeLocalVoice['healthCalls'] = [];
  const fake: IFakeLocalVoice = {
    transcribeCalls,
    synthesizeCalls,
    healthCalls,
    shutdownCalls: 0,
    runtime: {
      transcribe: async (pcm, sampleRate, language, model, signal) => {
        transcribeCalls.push({ pcm: Buffer.from(pcm), sampleRate, language, model, ...(signal ? { signal } : {}) });
        if (options.transcribe) return options.transcribe(pcm, sampleRate, language, model, signal);
        return 'ok';
      },
      synthesize: async (text, model, voice, speed, signal) => {
        synthesizeCalls.push({ text, model, voice, speed, ...(signal ? { signal } : {}) });
        if (options.synthesize) return options.synthesize(text, model, voice, speed, signal);
        return { pcm: Buffer.from([1, 0, 2, 0]), sampleRate: 22_050 };
      },
      health: async (payload, signal) => {
        healthCalls.push({ ...(payload ? { payload } : {}), ...(signal ? { signal } : {}) });
        if (options.health) return options.health(payload, signal);
        return { ok: true, sherpa: true, piperComponent: true };
      },
      shutdown: async () => {
        fake.shutdownCalls += 1;
      },
    },
  };
  return fake;
};

const buildWav = (
  audioFormat: number,
  channels: number,
  sampleRate: number,
  bitsPerSample: number,
  data: Buffer,
): Buffer => {
  const header = Buffer.alloc(44);
  const blockAlign = channels * (bitsPerSample / 8);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(audioFormat, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * blockAlign, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
};

const listen = async (server: HttpServer): Promise<number> => {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return address.port;
};

const closeServer = (server: HttpServer): Promise<void> => new Promise(resolve => {
  server.closeAllConnections?.();
  server.close(() => resolve());
});

test('parseWav parses PCM16 stereo and converts float32 stereo to mono 16-bit once', () => {
  const pcmData = Buffer.alloc(4);
  pcmData.writeInt16LE(1000, 0);
  pcmData.writeInt16LE(3000, 2);
  const pcmWav = buildWav(1, 2, 16_000, 16, pcmData);
  const parsedPcm = parseWav(pcmWav);
  assert.ok(parsedPcm);
  assert.equal(parsedPcm.sampleRate, 16_000);
  assert.equal(parsedPcm.channels, 2);
  assert.equal(parsedPcm.bitsPerSample, 16);
  assert.deepEqual(parsedPcm.pcm, pcmData);
  const monoPcm = toMonoPcm16(parsedPcm.pcm, parsedPcm.channels, parsedPcm.bitsPerSample);
  assert.equal(monoPcm.length, 2);
  assert.equal(monoPcm.readInt16LE(0), 2000);

  const floatData = Buffer.alloc(8);
  floatData.writeFloatLE(0.5, 0);
  floatData.writeFloatLE(0.25, 4);
  const floatWav = buildWav(3, 2, 24_000, 32, floatData);
  const parsedFloat = parseWav(floatWav);
  assert.ok(parsedFloat);
  assert.equal(parsedFloat.sampleRate, 24_000);
  assert.equal(parsedFloat.channels, 1);
  assert.equal(parsedFloat.bitsPerSample, 16);
  assert.equal(parsedFloat.pcm.length, 2);
  assert.equal(parsedFloat.pcm.readInt16LE(0), 12_288);
  const recomputed = toMonoPcm16(parsedFloat.pcm, parsedFloat.channels, parsedFloat.bitsPerSample);
  assert.deepEqual(recomputed, parsedFloat.pcm);
});

test('limitTtsPcm attenuates loud PCM16LE to a 16000 peak proportionally', () => {
  const loud = Buffer.alloc(8);
  loud.writeInt16LE(30_000, 0);
  loud.writeInt16LE(-30_000, 2);
  loud.writeInt16LE(15_000, 4);
  loud.writeInt16LE(0, 6);
  const original = Buffer.from(loud);

  const limited = limitTtsPcm(loud);
  assert.notEqual(limited, loud);
  assert.equal(limited.length, loud.length);
  assert.deepEqual(loud, original);
  assert.equal(limited.readInt16LE(0), 16_000);
  assert.equal(limited.readInt16LE(2), -16_000);
  assert.equal(limited.readInt16LE(4), 8_000);
  assert.equal(limited.readInt16LE(6), 0);
  for (let offset = 0; offset < limited.length; offset += 2) {
    assert.ok(Math.abs(limited.readInt16LE(offset)) <= 16_000);
  }
});

test('limitTtsPcm keeps quiet PCM byte-identical and preserves an odd trailing byte', () => {
  const quiet = Buffer.alloc(6);
  quiet.writeInt16LE(16_000, 0);
  quiet.writeInt16LE(-16_000, 2);
  quiet.writeInt16LE(12_345, 4);
  const originalQuiet = Buffer.from(quiet);
  const quietResult = limitTtsPcm(quiet);
  assert.deepEqual(quietResult, originalQuiet);
  assert.deepEqual(quiet, originalQuiet);
  assert.deepEqual(limitTtsPcm(Buffer.alloc(0)), Buffer.alloc(0));
  assert.deepEqual(limitTtsPcm(Buffer.from([0x7f])), Buffer.from([0x7f]));

  const loudOdd = Buffer.alloc(5);
  loudOdd.writeInt16LE(30_000, 0);
  loudOdd.writeInt16LE(-30_000, 2);
  loudOdd[4] = 0xab;
  const limitedOdd = limitTtsPcm(loudOdd);
  assert.equal(limitedOdd.length, 5);
  assert.equal(limitedOdd.readInt16LE(0), 16_000);
  assert.equal(limitedOdd.readInt16LE(2), -16_000);
  assert.equal(limitedOdd[4], 0xab);
});

test('TTS provider applies the peak limiter to synthesized PCM from local runtime', async () => {
  const loud = Buffer.alloc(8);
  loud.writeInt16LE(30_000, 0);
  loud.writeInt16LE(-30_000, 2);
  loud.writeInt16LE(10_000, 4);
  loud.writeInt16LE(0, 6);
  const fake = createFakeLocalVoice({
    synthesize: async () => ({ pcm: Buffer.from(loud), sampleRate: 24_000 }),
  });
  const settings = normalizeVoiceSettings({
    tts: {
      provider: 'sherpa',
      model: 'test-model',
      voice: 'test-voice',
      sampleRate: 24_000,
    },
  });
  assert.equal(settings.tts.url, '');
  const result = await createVoiceProviders(settings, { localVoice: fake.runtime }).tts.synthesize('Привет');
  assert.equal(result.sampleRate, 24_000);
  assert.equal(result.pcm.length, loud.length);
  assert.equal(result.pcm.readInt16LE(0), 16_000);
  assert.equal(result.pcm.readInt16LE(2), -16_000);
  assert.equal(result.pcm.readInt16LE(4), 5_333);
  assert.equal(result.pcm.readInt16LE(6), 0);
  assert.deepEqual(fake.synthesizeCalls, [{
    text: 'Привет',
    model: 'test-model',
    voice: 'test-voice',
    speed: 1,
  }]);
});

test('openai TTS provider decodes float32 stereo WAV without double conversion', async () => {
  const floatData = Buffer.alloc(8);
  floatData.writeFloatLE(0.5, 0);
  floatData.writeFloatLE(0.25, 4);
  const wav = buildWav(3, 2, 24_000, 32, floatData);
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === '/audio/speech') {
      response.writeHead(200, { 'content-type': 'audio/wav' });
      response.end(wav);
      return;
    }
    response.writeHead(404).end();
  });
  const port = await listen(server);
  try {
    const settings = normalizeVoiceSettings({
      tts: { provider: 'openai', url: `http://127.0.0.1:${port}`, sampleRate: 24_000 },
    });
    const providers = createVoiceProviders(settings, { localVoice: createFakeLocalVoice().runtime });
    const result = await providers.tts.synthesize('Привет');
    assert.equal(result.sampleRate, 24_000);
    assert.equal(result.pcm.length, 2);
    assert.equal(result.pcm.readInt16LE(0), 12_288);
  } finally {
    await closeServer(server);
  }
});

test('requestBuffer reports timeouts while reading headers and body', async () => {
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === '/body-hang') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.write('{"partial":');
      return;
    }
    // /headers-hang: accept the request and never respond.
  });
  const port = await listen(server);
  try {
    await assert.rejects(
      requestBuffer(`http://127.0.0.1:${port}/headers-hang`, { method: 'POST', body: '{}' }, 80),
      /Provider request timed out after 80ms/,
    );
    await assert.rejects(
      requestBuffer(`http://127.0.0.1:${port}/body-hang`, { method: 'GET' }, 80),
      /Provider request timed out after 80ms/,
    );
  } finally {
    await closeServer(server);
  }
});

test('requestBuffer forwards external AbortController cancellation promptly', async () => {
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === '/ok') {
      response.writeHead(200).end('ok');
      return;
    }
    // Never respond.
  });
  const port = await listen(server);
  try {
    const controller = new AbortController();
    const started = Date.now();
    const pending = requestBuffer(
      `http://127.0.0.1:${port}/hang`,
      { method: 'GET' },
      5_000,
      controller.signal,
    );
    setTimeout(() => controller.abort(new Error('cancelled-by-test')), 50);
    await assert.rejects(pending, error =>
      error instanceof Error
      && (error.name === 'AbortError' || error.message.includes('cancelled-by-test')));
    assert.ok(Date.now() - started < 2_000);

    const ok = await requestBuffer(`http://127.0.0.1:${port}/ok`, { method: 'GET' }, 5_000);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.toString('utf8'), 'ok');
  } finally {
    await closeServer(server);
  }
});

test('openai LLM provider sends top_p, max_tokens, extra body/headers and lists models', async () => {
  const requests: Array<{ method?: string; url?: string; headers: IncomingHttpHeaders; body?: Record<string, unknown> }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const body = raw ? JSON.parse(raw) as Record<string, unknown> : undefined;
      requests.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        ...(body !== undefined ? { body } : {}),
      });
      if (request.url === '/v1/chat/completions') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
        return;
      }
      if (request.url === '/v1/models') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ data: [{ id: 'model-a' }, { id: 'model-b' }] }));
        return;
      }
      response.writeHead(404).end();
    });
  });
  const port = await listen(server);
  try {
    const settings = normalizeVoiceSettings({
      llm: {
        provider: 'openai',
        url: `http://127.0.0.1:${port}/v1`,
        model: 'qwen',
        apiKey: 'sk-test',
        temperature: 0.4,
        topP: 0.8,
        maxTokens: 128,
        extraHeaders: '{"X-Custom":"yes","content-type":"text/plain","Authorization":"Bearer evil"}',
        extraBody: '{"seed":42,"model":"ignored"}',
      },
    });
    const providers = createVoiceProviders(settings, { localVoice: createFakeLocalVoice().runtime });
    const result = await providers.llm.chat([{ role: 'user', content: 'hello' }], []);
    assert.equal(result.content, 'ok');
    assert.deepEqual(result.toolCalls, []);

    const chatRequest = requests.find(item => item.url === '/v1/chat/completions');
    assert.ok(chatRequest?.body);
    assert.equal(chatRequest.body.model, 'qwen');
    assert.equal(chatRequest.body.top_p, 0.8);
    assert.equal(chatRequest.body.max_tokens, 128);
    assert.equal(chatRequest.body.seed, 42);
    assert.equal(chatRequest.headers['x-custom'], 'yes');
    assert.equal(chatRequest.headers['content-type'], 'application/json');
    assert.equal(chatRequest.headers.authorization, 'Bearer sk-test');

    const models = await providers.llm.listModels?.();
    assert.deepEqual(models, ['model-a', 'model-b']);
    const modelsRequest = requests.find(item => item.url === '/v1/models');
    assert.equal(modelsRequest?.headers['x-custom'], 'yes');
    assert.equal(modelsRequest?.headers.authorization, 'Bearer sk-test');
  } finally {
    await closeServer(server);
  }
});

test('ollama LLM provider normalizes URLs, converts tool messages and sends options', async () => {
  let chatBody: Record<string, unknown> | undefined;
  let chatHeaders: IncomingHttpHeaders | undefined;
  let tagsCalls = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      if (request.url === '/api/chat') {
        chatHeaders = request.headers;
        chatBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          message: {
            role: 'assistant',
            content: '',
            tool_calls: [{
              function: { name: 'intent__HassTurnOn', arguments: { area: 'кухня' } },
            }],
          },
        }));
        return;
      }
      if (request.url === '/api/tags') {
        tagsCalls += 1;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          models: [{ name: 'qwen2.5:7b-instruct' }, { name: 'qwen3:8b' }],
        }));
        return;
      }
      response.writeHead(404).end();
    });
  });
  const port = await listen(server);
  try {
    const settings = normalizeVoiceSettings({
      llm: {
        provider: 'ollama',
        url: `http://127.0.0.1:${port}/v1/`,
        model: 'qwen2.5:7b-instruct',
        temperature: 0.4,
        topP: 0.9,
        maxTokens: 256,
        numCtx: 4096,
        keepAlive: '5m',
        extraHeaders: '{"X-Ollama":"1"}',
        extraBody: '{"think":false,"options":{"repeat_penalty":1.1}}',
      },
    });
    const providers = createVoiceProviders(settings, { localVoice: createFakeLocalVoice().runtime });
    const result = await providers.llm.chat(
      [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'turn on' },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{
            id: 'call_1',
            type: 'function',
            function: { name: 'intent__HassTurnOn', arguments: '{"area":"кухня"}' },
          }],
        },
        { role: 'tool', tool_call_id: 'call_1', name: 'intent__HassTurnOn', content: '{"success":true}' },
      ],
      [{
        type: 'function',
        function: {
          name: 'intent__HassTurnOn',
          description: 'Turns on a device',
          parameters: { type: 'object', properties: {} },
        },
      }],
    );

    assert.equal(result.content, '');
    assert.equal(result.toolCalls.length, 1);
    assert.equal(result.toolCalls[0]?.function.name, 'intent__HassTurnOn');
    assert.ok(result.toolCalls[0]?.id);
    assert.deepEqual(JSON.parse(result.toolCalls[0]?.function.arguments ?? '{}'), { area: 'кухня' });

    assert.ok(chatBody);
    assert.equal(chatBody.model, 'qwen2.5:7b-instruct');
    assert.equal(chatBody.stream, false);
    assert.equal(chatBody.keep_alive, '5m');
    assert.equal(chatBody.think, false);
    assert.ok(Array.isArray(chatBody.tools));
    const options = chatBody.options as Record<string, unknown>;
    assert.equal(options.temperature, 0.4);
    assert.equal(options.top_p, 0.9);
    assert.equal(options.num_ctx, 4096);
    assert.equal(options.num_predict, 256);
    assert.equal(options.repeat_penalty, 1.1);

    const messages = chatBody.messages as Array<Record<string, unknown>>;
    assert.equal(messages.length, 4);
    const assistant = messages[2];
    assert.ok(Array.isArray(assistant?.tool_calls));
    const convertedCalls = assistant.tool_calls as Array<{ function: { arguments: unknown } }>;
    assert.deepEqual(convertedCalls[0]?.function.arguments, { area: 'кухня' });
    const toolMessage = messages[3];
    assert.equal(toolMessage?.role, 'tool');
    assert.equal(toolMessage?.content, '{"success":true}');
    assert.equal(toolMessage?.tool_call_id, 'call_1');
    assert.equal(toolMessage?.tool_name, 'intent__HassTurnOn');

    assert.equal(chatHeaders?.['x-ollama'], '1');
    assert.equal(chatHeaders?.authorization, undefined);

    const models = await providers.llm.listModels?.();
    assert.deepEqual(models, ['qwen2.5:7b-instruct', 'qwen3:8b']);
    assert.ok(tagsCalls >= 1);
    const health = await providers.llm.health?.();
    assert.equal(health?.ok, true);
  } finally {
    await closeServer(server);
  }
});

test('ollama LLM provider sends keep_alive -1 as a number and durations as strings', async () => {
  const keepAlives: unknown[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      if (request.url === '/api/chat') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        keepAlives.push(body.keep_alive);
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ message: { role: 'assistant', content: 'ok' } }));
        return;
      }
      response.writeHead(404).end();
    });
  });
  const port = await listen(server);
  try {
    for (const keepAlive of [' -1 ', '24h']) {
      const settings = normalizeVoiceSettings({
        llm: {
          provider: 'ollama',
          url: `http://127.0.0.1:${port}`,
          model: 'qwen2.5:7b-instruct',
          keepAlive,
        },
      });
      await createVoiceProviders(settings, { localVoice: createFakeLocalVoice().runtime }).llm.chat([{ role: 'user', content: 'hi' }], []);
    }
    assert.deepEqual(keepAlives, [-1, '24h']);
  } finally {
    await closeServer(server);
  }
});

test('ollama LLM provider lists loaded models from /api/ps and OpenAI exposes none', async () => {
  const requests: Array<{ method?: string; url?: string }> = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    if (request.url === '/api/ps') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({
        models: [
          { name: 'qwen2.5:1.5b-instruct' },
          { model: 'other:7b' },
          { name: '  spaced  ' },
          { name: '' },
        ],
      }));
      return;
    }
    response.writeHead(404).end();
  });
  const port = await listen(server);
  try {
    const ollama = createVoiceProviders(normalizeVoiceSettings({
      llm: {
        provider: 'ollama',
        url: `http://127.0.0.1:${port}`,
        model: 'qwen2.5:7b-instruct',
      },
    }), { localVoice: createFakeLocalVoice().runtime }).llm;
    assert.ok(ollama.listLoadedModels);
    assert.deepEqual(
      await ollama.listLoadedModels(),
      ['qwen2.5:1.5b-instruct', 'other:7b', 'spaced'],
    );

    const openAi = createVoiceProviders(normalizeVoiceSettings({
      llm: {
        provider: 'openai',
        url: 'http://127.0.0.1:1/v1',
        model: 'gpt-4o-mini',
      },
    }), { localVoice: createFakeLocalVoice().runtime }).llm;
    assert.equal(openAi.listLoadedModels, undefined);
    assert.deepEqual(requests, [{ method: 'GET', url: '/api/ps' }]);
  } finally {
    await closeServer(server);
  }
});

test('gigaedge and sherpa TTS providers call local runtime with model, voice and sample rate', async () => {
  const fake = createFakeLocalVoice({
    synthesize: async (_text, model) => ({
      pcm: Buffer.from([1, 0, 2, 0]),
      sampleRate: model === 'gigaedge-ru' ? 24_000 : 22_050,
    }),
  });
  const gigaSettings = normalizeVoiceSettings({
    tts: {
      provider: 'gigaedge',
      url: 'http://127.0.0.1:8765',
      model: 'gigaedge-ru',
      voice: 'ru-giga-f01',
      sampleRate: 24_000,
    },
  });
  assert.equal(gigaSettings.tts.url, '');
  const gigaResult = await createVoiceProviders(gigaSettings, { localVoice: fake.runtime }).tts.synthesize('Привет');
  assert.equal(gigaResult.sampleRate, 24_000);
  assert.deepEqual([...gigaResult.pcm], [1, 0, 2, 0]);

  const sherpaSettings = normalizeVoiceSettings({
    tts: {
      provider: 'sherpa',
      url: 'http://127.0.0.1:8765',
      model: 'vits-piper-ru_RU-denis-medium',
      voice: 'denis',
      sampleRate: 22_050,
    },
  });
  assert.equal(sherpaSettings.tts.url, '');
  const sherpaResult = await createVoiceProviders(sherpaSettings, { localVoice: fake.runtime }).tts.synthesize('Привет');
  assert.equal(sherpaResult.sampleRate, 22_050);

  assert.deepEqual(fake.synthesizeCalls.map(call => ({
    text: call.text,
    model: call.model,
    voice: call.voice,
    speed: call.speed,
  })), [
    { text: 'Привет', model: 'gigaedge-ru', voice: 'ru-giga-f01', speed: 1 },
    { text: 'Привет', model: 'vits-piper-ru_RU-denis-medium', voice: 'denis', speed: 1 },
  ]);
});

test('local TTS health reports missing component, model and gigaedge restrictions', async () => {
  let health: ILocalVoiceHealth = {
    ok: true,
    sherpa: true,
    piperComponent: true,
    platform: 'linux-x64',
    gigaedge: true,
    modelInstalled: true,
  };
  let healthError: Error | null = null;
  const fake = createFakeLocalVoice({
    health: async () => {
      if (healthError) throw healthError;
      return health;
    },
  });

  const sherpaSettings = normalizeVoiceSettings({
    tts: { provider: 'sherpa', model: 'vits-piper-ru_RU-dmitri-medium', voice: 'dmitri' },
  });
  const sherpa = createVoiceProviders(sherpaSettings, { localVoice: fake.runtime }).tts;
  assert.deepEqual(await sherpa.health?.(), { ok: true });
  assert.deepEqual(fake.healthCalls[0]?.payload, {
    kind: 'tts',
    model: 'vits-piper-ru_RU-dmitri-medium',
    voice: 'dmitri',
  });

  health = { ok: true, sherpa: true, piperComponent: false };
  assert.deepEqual(await sherpa.health?.(), {
    ok: false,
    message: 'piper-phonemize component is not installed',
  });

  health = { ok: true, sherpa: true, piperComponent: true, modelInstalled: false };
  assert.deepEqual(await sherpa.health?.(), {
    ok: false,
    message: 'TTS model is not installed: vits-piper-ru_RU-dmitri-medium',
  });

  health = { ok: false, sherpa: false, piperComponent: false, message: 'worker offline' };
  assert.deepEqual(await sherpa.health?.(), { ok: false, message: 'worker offline' });

  health = { ok: true, sherpa: true, piperComponent: true };
  healthError = new Error('runtime exploded');
  assert.deepEqual(await sherpa.health?.(), { ok: false, message: 'runtime exploded' });
  healthError = null;

  const gigaSettings = normalizeVoiceSettings({
    tts: { provider: 'gigaedge', model: 'gigaedge-ru', voice: 'ru-giga-f01' },
  });
  const giga = createVoiceProviders(gigaSettings, { localVoice: fake.runtime }).tts;
  health = { ok: true, sherpa: true, piperComponent: false, platform: 'darwin-arm64', gigaedge: true };
  assert.deepEqual(await giga.health?.(), {
    ok: false,
    message: 'GigaEdge TTS is supported only on linux-x64',
  });

  health = { ok: true, sherpa: true, piperComponent: false, platform: 'linux-x64', gigaedge: false };
  assert.deepEqual(await giga.health?.(), {
    ok: false,
    message: 'GigaEdge engine or model is not installed',
  });

  health = { ok: true, sherpa: true, piperComponent: false, platform: 'linux-x64', gigaedge: true };
  assert.deepEqual(await giga.health?.(), { ok: true });
  assert.deepEqual(fake.healthCalls[fake.healthCalls.length - 1]?.payload, {
    kind: 'tts',
    model: 'gigaedge-ru',
    voice: 'ru-giga-f01',
  });
});

test('local ASR has no checkTurn and delegates transcribe to the local runtime', async () => {
  const pcm = Buffer.from([1, 0, 2, 0]);
  const fake = createFakeLocalVoice({
    transcribe: async (_pcm, _sampleRate, _language, model) => {
      if (model === 'fail-model') throw new Error('asr failed');
      return 'распознано';
    },
  });
  const settings = normalizeVoiceSettings({
    asr: { provider: 'sherpa', model: 'test-model', language: 'en' },
  });
  assert.equal(settings.asr.url, '');
  const providers = createVoiceProviders(settings, { localVoice: fake.runtime });
  assert.equal(providers.asr.checkTurn, undefined);
  assert.equal(await providers.asr.transcribe(pcm, 16_000), 'распознано');
  assert.equal(fake.transcribeCalls.length, 1);
  assert.deepEqual([...fake.transcribeCalls[0]!.pcm], [...pcm]);
  assert.equal(fake.transcribeCalls[0]?.sampleRate, 16_000);
  assert.equal(fake.transcribeCalls[0]?.language, 'en');
  assert.equal(fake.transcribeCalls[0]?.model, 'test-model');

  const openai = createVoiceProviders(normalizeVoiceSettings({
    asr: { provider: 'openai', url: 'http://127.0.0.1:1/v1', model: 'whisper-1' },
  }), { localVoice: fake.runtime });
  assert.equal(openai.asr.checkTurn, undefined);
});

test('local ASR health reports missing runtime and model', async () => {
  let health: ILocalVoiceHealth = { ok: true, sherpa: true, piperComponent: true, modelInstalled: true };
  let healthError: Error | null = null;
  const fake = createFakeLocalVoice({
    health: async () => {
      if (healthError) throw healthError;
      return health;
    },
  });
  const settings = normalizeVoiceSettings({
    asr: { provider: 'sherpa', model: 'test-model', language: 'ru' },
  });
  const asr = createVoiceProviders(settings, { localVoice: fake.runtime }).asr;
  assert.deepEqual(await asr.health?.(), { ok: true });
  assert.deepEqual(fake.healthCalls[0]?.payload, { kind: 'asr', model: 'test-model' });

  health = { ok: false, sherpa: false, piperComponent: false, message: 'worker failed' };
  assert.deepEqual(await asr.health?.(), { ok: false, message: 'worker failed' });

  health = { ok: true, sherpa: false, piperComponent: false };
  assert.deepEqual(await asr.health?.(), { ok: false, message: 'sherpa-onnx runtime is not available' });

  health = { ok: true, sherpa: true, piperComponent: true, modelInstalled: false };
  assert.deepEqual(await asr.health?.(), { ok: false, message: 'ASR model is not installed: test-model' });

  health = { ok: true, sherpa: true, piperComponent: true };
  healthError = new Error('runtime exploded');
  assert.deepEqual(await asr.health?.(), { ok: false, message: 'runtime exploded' });
});

test('ASR providers apply the voice dictionary and pass a prompt to OpenAI', async () => {
  const sherpaTexts = ['Turn on VSP now.', 'Open the views pub.'];
  let sherpaCalls = 0;
  const fake = createFakeLocalVoice({
    transcribe: async () => {
      const text = sherpaTexts[Math.min(sherpaCalls, sherpaTexts.length - 1)] ?? '';
      sherpaCalls += 1;
      return text;
    },
  });
  let lastMultipart: Buffer | undefined;
  let lastAuth: string | undefined;
  let multipartCount = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      if (request.url === '/audio/transcriptions') {
        multipartCount += 1;
        lastMultipart = body;
        lastAuth = request.headers.authorization;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ text: 'Open the views pub.' }));
        return;
      }
      response.writeHead(404).end();
    });
  });
  const port = await listen(server);
  try {
    const sherpaFuzzy = normalizeVoiceSettings({
      asr: {
        provider: 'sherpa',
        model: 'test-model',
        customWords: 'Vuesp',
      },
    });
    const fuzzy = await createVoiceProviders(sherpaFuzzy, { localVoice: fake.runtime })
      .asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.equal(fuzzy, 'Turn on Vuesp now.');

    const sherpaReplacements = normalizeVoiceSettings({
      asr: {
        provider: 'sherpa',
        model: 'test-model',
        replacements: 'views pub = Vuesp',
      },
    });
    const replaced = await createVoiceProviders(sherpaReplacements, { localVoice: fake.runtime })
      .asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.equal(replaced, 'Open the Vuesp.');
    assert.equal(sherpaCalls, 2);

    const openaiWithPrompt = normalizeVoiceSettings({
      asr: {
        provider: 'openai',
        url: `http://127.0.0.1:${port}`,
        model: 'whisper-1',
        language: 'ru',
        apiKey: 'sk-test',
        customWords: 'Vuesp\nGigaEdge',
        replacements: 'views pub = Vuesp',
      },
    });
    const corrected = await createVoiceProviders(openaiWithPrompt, { localVoice: fake.runtime })
      .asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.equal(corrected, 'Open the Vuesp.');
    assert.equal(lastAuth, 'Bearer sk-test');
    assert.ok(lastMultipart);
    assert.ok(lastMultipart.includes(Buffer.from('name="file"')));
    assert.ok(lastMultipart.includes(Buffer.from('name="model"')));
    assert.ok(lastMultipart.includes(Buffer.from('name="language"')));
    assert.ok(lastMultipart.includes(Buffer.from('name="prompt"')));
    assert.ok(lastMultipart.includes(Buffer.from('Словарь: Vuesp, GigaEdge')));

    const openaiWithoutPrompt = normalizeVoiceSettings({
      asr: {
        provider: 'openai',
        url: `http://127.0.0.1:${port}`,
        model: 'whisper-1',
        language: 'ru',
        customWords: '',
      },
    });
    await createVoiceProviders(openaiWithoutPrompt, { localVoice: fake.runtime })
      .asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.ok(lastMultipart);
    assert.equal(lastMultipart.includes(Buffer.from('name="prompt"')), false);
    assert.equal(lastMultipart.includes(Buffer.from('name="language"')), true);

    const openaiAutoLanguage = normalizeVoiceSettings({
      asr: {
        provider: 'openai',
        url: `http://127.0.0.1:${port}`,
        model: 'whisper-1',
        language: 'auto',
        customWords: '',
      },
    });
    await createVoiceProviders(openaiAutoLanguage, { localVoice: fake.runtime })
      .asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.ok(lastMultipart);
    assert.equal(lastMultipart.includes(Buffer.from('name="language"')), false);

    const openaiEmptyLanguage = normalizeVoiceSettings({
      asr: {
        provider: 'openai',
        url: `http://127.0.0.1:${port}`,
        model: 'whisper-1',
        language: '',
        customWords: '',
      },
    });
    await createVoiceProviders(openaiEmptyLanguage, { localVoice: fake.runtime })
      .asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.ok(lastMultipart);
    assert.equal(lastMultipart.includes(Buffer.from('name="language"')), false);
    assert.equal(multipartCount, 4);
  } finally {
    await closeServer(server);
  }
});
