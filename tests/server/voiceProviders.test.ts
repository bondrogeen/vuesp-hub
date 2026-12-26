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

test('TTS provider applies the peak limiter to synthesized PCM', async () => {
  const loud = Buffer.alloc(8);
  loud.writeInt16LE(30_000, 0);
  loud.writeInt16LE(-30_000, 2);
  loud.writeInt16LE(10_000, 4);
  loud.writeInt16LE(0, 6);
  const server = createServer((request, response) => {
    request.resume();
    if (request.url === '/synthesize') {
      response.writeHead(200, { 'content-type': 'audio/pcm', 'x-sample-rate': '24000' });
      response.end(loud);
      return;
    }
    response.writeHead(404).end();
  });
  const port = await listen(server);
  try {
    const settings = normalizeVoiceSettings({
      tts: {
        provider: 'sherpa',
        url: `http://127.0.0.1:${port}`,
        model: 'test-model',
        voice: 'test-voice',
        sampleRate: 24_000,
      },
    });
    const result = await createVoiceProviders(settings).tts.synthesize('Привет');
    assert.equal(result.sampleRate, 24_000);
    assert.equal(result.pcm.length, loud.length);
    assert.equal(result.pcm.readInt16LE(0), 16_000);
    assert.equal(result.pcm.readInt16LE(2), -16_000);
    assert.equal(result.pcm.readInt16LE(4), 5_333);
    assert.equal(result.pcm.readInt16LE(6), 0);
  } finally {
    await closeServer(server);
  }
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
    const providers = createVoiceProviders(settings);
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
    const providers = createVoiceProviders(settings);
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
    const providers = createVoiceProviders(settings);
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

test('gigaedge and sherpa TTS providers call local sidecar with model and voice', async () => {
  const requests: Array<{ body?: Record<string, unknown> }> = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      if (request.url === '/synthesize') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        requests.push({ body });
        const sampleRate = body.model === 'gigaedge-ru' ? '24000' : '22050';
        response.writeHead(200, { 'content-type': 'audio/pcm', 'x-sample-rate': sampleRate });
        response.end(Buffer.from([1, 0, 2, 0]));
        return;
      }
      response.writeHead(404).end();
    });
  });
  const port = await listen(server);
  try {
    const gigaSettings = normalizeVoiceSettings({
      tts: {
        provider: 'gigaedge',
        url: `http://127.0.0.1:${port}`,
        model: 'gigaedge-ru',
        voice: 'ru-giga-f01',
        sampleRate: 24000,
      },
    });
    const gigaResult = await createVoiceProviders(gigaSettings).tts.synthesize('Привет');
    assert.equal(gigaResult.sampleRate, 24000);
    assert.deepEqual([...gigaResult.pcm], [1, 0, 2, 0]);

    const sherpaSettings = normalizeVoiceSettings({
      tts: {
        provider: 'sherpa',
        url: `http://127.0.0.1:${port}`,
        model: 'vits-piper-ru_RU-denis-medium',
        voice: 'denis',
        sampleRate: 22050,
      },
    });
    const sherpaResult = await createVoiceProviders(sherpaSettings).tts.synthesize('Привет');
    assert.equal(sherpaResult.sampleRate, 22050);

    assert.equal(requests.length, 2);
    assert.equal(requests[0]?.body?.text, 'Привет');
    assert.equal(requests[0]?.body?.model, 'gigaedge-ru');
    assert.equal(requests[0]?.body?.voice, 'ru-giga-f01');
    assert.equal(requests[0]?.body?.speed, 1);
    assert.equal(requests[1]?.body?.model, 'vits-piper-ru_RU-denis-medium');
    assert.equal(requests[1]?.body?.voice, 'denis');
  } finally {
    await closeServer(server);
  }
});

test('sherpa ASR checkTurn posts PCM to /turn and degrades on HTTP errors or timeout', async () => {
  let lastTurnBody: unknown;
  let turnMode: 'ok' | 'error' | 'hang' = 'ok';
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      if (request.url !== '/turn') {
        response.writeHead(404).end();
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      lastTurnBody = raw ? JSON.parse(raw) as unknown : undefined;
      if (turnMode === 'ok') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ complete: true, probability: 0.75 }));
        return;
      }
      if (turnMode === 'error') {
        response.writeHead(503, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'turn unavailable' }));
        return;
      }
      // hang without sending headers to trigger the provider timeout
    });
  });
  const port = await listen(server);
  try {
    const pcm = Buffer.from([1, 0, 2, 0]);
    const settings = normalizeVoiceSettings({
      asr: { provider: 'sherpa', url: `http://127.0.0.1:${port}`, model: 'test-model' },
    });
    const providers = createVoiceProviders(settings);
    assert.equal(typeof providers.asr.checkTurn, 'function');
    const ok = await providers.asr.checkTurn?.(pcm, 16_000);
    assert.deepEqual(ok, { complete: true, probability: 0.75 });
    assert.deepEqual(lastTurnBody, {
      pcmBase64: pcm.toString('base64'),
      sampleRate: 16_000,
    });

    turnMode = 'error';
    assert.equal(await providers.asr.checkTurn?.(pcm, 16_000), null);

    const pcmInvalid = await (async () => {
      turnMode = 'ok';
      lastTurnBody = undefined;
      const invalidServer = createServer((request, response) => {
        request.resume();
        if (request.url === '/turn') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ complete: true, probability: 'not-a-number' }));
          return;
        }
        response.writeHead(404).end();
      });
      const invalidPort = await listen(invalidServer);
      try {
        const invalidSettings = normalizeVoiceSettings({
          asr: { provider: 'sherpa', url: `http://127.0.0.1:${invalidPort}`, model: 'test-model' },
        });
        return await createVoiceProviders(invalidSettings).asr.checkTurn?.(pcm, 16_000);
      } finally {
        await closeServer(invalidServer);
      }
    })();
    assert.deepEqual(pcmInvalid, { complete: true, probability: 0 });

    turnMode = 'hang';
    assert.equal(await providers.asr.checkTurn?.(pcm, 16_000), null);

    const openai = createVoiceProviders(normalizeVoiceSettings({
      asr: { provider: 'openai', url: `http://127.0.0.1:${port}`, model: 'whisper-1' },
    }));
    assert.equal(openai.asr.checkTurn, undefined);
  } finally {
    await closeServer(server);
  }
});

test('ASR providers apply the voice dictionary and pass a prompt to OpenAI', async () => {
  const sherpaTexts = ['Turn on VSP now.', 'Open the views pub.'];
  let sherpaCalls = 0;
  let lastMultipart: Buffer | undefined;
  let lastAuth: string | undefined;
  let multipartCount = 0;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      if (request.url === '/transcribe') {
        const text = sherpaTexts[Math.min(sherpaCalls, sherpaTexts.length - 1)] ?? '';
        sherpaCalls += 1;
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ text }));
        return;
      }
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
        url: `http://127.0.0.1:${port}`,
        model: 'test-model',
        customWords: 'Vuesp',
      },
    });
    const fuzzy = await createVoiceProviders(sherpaFuzzy).asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.equal(fuzzy, 'Turn on Vuesp now.');

    const sherpaReplacements = normalizeVoiceSettings({
      asr: {
        provider: 'sherpa',
        url: `http://127.0.0.1:${port}`,
        model: 'test-model',
        replacements: 'views pub = Vuesp',
      },
    });
    const replaced = await createVoiceProviders(sherpaReplacements).asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.equal(replaced, 'Open the Vuesp.');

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
    const corrected = await createVoiceProviders(openaiWithPrompt).asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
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
    await createVoiceProviders(openaiWithoutPrompt).asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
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
    await createVoiceProviders(openaiAutoLanguage).asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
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
    await createVoiceProviders(openaiEmptyLanguage).asr.transcribe(Buffer.from([1, 0, 2, 0]), 16_000);
    assert.ok(lastMultipart);
    assert.equal(lastMultipart.includes(Buffer.from('name="language"')), false);
    assert.equal(multipartCount, 4);
  } finally {
    await closeServer(server);
  }
});
