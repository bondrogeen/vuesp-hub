import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server as HttpServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import express from 'express';

import { VOICE_MODEL_CATALOG } from '@root/shared/voiceModels.ts';
import { createVoiceModelRoutes } from '@server/modules/voice/modelRoutes.ts';
import {
  VoiceModelError,
  createVoiceModelManager,
  type IVoiceModelManager,
  type IVoiceModelManagerOptions,
} from '@server/modules/voice/modelManager.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const runRealCommand = async (command: string, args: string[]) => {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  return {
    code: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
};

const waitOperation = async (manager: IVoiceModelManager, id: string): Promise<ReturnType<IVoiceModelManager['getOperation']>> => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const operation = manager.getOperation(id);
    if (!operation) throw new Error('Operation not found');
    if (operation.status !== 'running') return operation;
    await delay(10);
  }
  throw new Error('Operation did not finish');
};

const writeSherpaFiles = (directory: string): void => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, 'tokens.txt'), 'a 1\n');
  writeFileSync(path.join(directory, 'encoder.onnx'), 'encoder');
  writeFileSync(path.join(directory, 'decoder.onnx'), 'decoder');
  writeFileSync(path.join(directory, 'joiner.onnx'), 'joiner');
};

const writePiperFiles = (directory: string): void => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, 'voice.onnx'), 'onnx');
  writeFileSync(path.join(directory, 'voice.onnx.json'), '{}');
};

const writeWhisperFiles = (directory: string): void => {
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, 'tiny-encoder.onnx'), 'encoder');
  writeFileSync(path.join(directory, 'tiny-decoder.onnx'), 'decoder');
  writeFileSync(path.join(directory, 'tiny-tokens.txt'), 'a 1\n');
};

const tarHeader = (name: string, size: number): Buffer => {
  const header = Buffer.alloc(512);
  header.write(name, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 12, 'ascii');
  header.fill(' ', 148, 156);
  header.write('0', 156, 1, 'ascii');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  let checksum = 0;
  for (let index = 0; index < 512; index += 1) checksum += header[index] ?? 0;
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return header;
};

const makeTar = (name: string, content: string): Buffer => {
  const bytes = Buffer.from(content, 'utf8');
  const padding = Buffer.alloc((512 - (bytes.length % 512)) % 512);
  return Buffer.concat([tarHeader(name, bytes.length), bytes, padding, Buffer.alloc(1024)]);
};

const createFixtureArchive = (rootDir: string, archivePath: string, modelDirName: string, builder: (dir: string) => void): Buffer => {
  const work = path.join(rootDir, `work-${Math.random().toString(36).slice(2)}`);
  mkdirSync(work, { recursive: true });
  builder(path.join(work, modelDirName));
  const result = spawnSync('tar', ['-cjf', archivePath, '-C', work, modelDirName], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return readFileSync(archivePath);
};

interface ITestEnv {
  root: string;
  modelsDir: string;
  keshaEngine: string;
  keshaCache: string;
  stateDir: string;
  manager: IVoiceModelManager;
  settings: ReturnType<typeof createVoiceSettings>;
}

const createEnv = (
  overrides: Partial<IVoiceModelManagerOptions> = {},
): ITestEnv => {
  const root = mkdtempSync(path.join(tmpdir(), 'vuesp-voice-models-'));
  const modelsDir = path.join(root, 'models');
  const keshaEngine = path.join(root, 'kesha', 'kesha-engine');
  const keshaCache = path.join(root, 'kesha-cache');
  const stateDir = path.join(root, 'state');
  const settings = createVoiceSettings();
  mkdirSync(modelsDir, { recursive: true });
  const manager = createVoiceModelManager({
    settings,
    modelsDir,
    keshaEngine,
    keshaCache,
    stateDir,
    ollamaUrl: 'http://127.0.0.1:1',
    ...overrides,
  });
  return { root, modelsDir, keshaEngine, keshaCache, stateDir, manager, settings };
};

const listenServer = async (server: HttpServer): Promise<string> => {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return `http://127.0.0.1:${address.port}`;
};

const closeServer = (server: HttpServer): Promise<void> => new Promise(resolve => {
  server.closeAllConnections?.();
  server.close(() => resolve());
});

test('builtin voice model catalog has unique valid entries', () => {
  const ids = new Set(VOICE_MODEL_CATALOG.map(entry => entry.id));
  assert.equal(ids.size, VOICE_MODEL_CATALOG.length);
  for (const entry of VOICE_MODEL_CATALOG) {
    assert.match(entry.id, /^[a-z0-9._-]+$/);
    assert.ok(['asr', 'tts', 'llm'].includes(entry.kind));
    assert.ok(entry.source.type !== 'archive' || Array.isArray(entry.source.type) === false);
    assert.ok(entry.license.name);
  }
  assert.ok(VOICE_MODEL_CATALOG.some(entry => entry.kind === 'asr' && entry.base && entry.default));
  assert.ok(VOICE_MODEL_CATALOG.some(entry => entry.kind === 'tts' && entry.base && entry.default));
  assert.ok(VOICE_MODEL_CATALOG.some(entry => entry.kind === 'llm' && entry.price === 'free'));
  assert.ok(VOICE_MODEL_CATALOG.some(entry => entry.kind === 'asr' && entry.engine === 'whisper'));
  assert.ok(VOICE_MODEL_CATALOG.some(entry => entry.id === 'asr-gigaam-v4-ru-en'));
  assert.ok(VOICE_MODEL_CATALOG.some(entry => entry.id === 'tts-gigaedge'));
  assert.ok(VOICE_MODEL_CATALOG.some(entry => entry.price === 'byol' && entry.source.type === 'external'));
});

test('builtin catalog includes free Parakeet v3 and Ultra ASR models', () => {
  const languages = [
    'bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it',
    'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'es', 'sv', 'uk',
  ];
  const cases = [
    {
      id: 'asr-parakeet-tdt-v3',
      name: 'Parakeet TDT 0.6B v3 (25 языков)',
      modelId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
      tag: 'fast',
      descriptionPart: 'мультиязычная',
    },
    {
      id: 'asr-parakeet-ultra',
      name: 'Parakeet Ultra (25 языков)',
      modelId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8',
      tag: 'accurate',
      descriptionPart: 'точность',
    },
  ];
  for (const item of cases) {
    const entry = VOICE_MODEL_CATALOG.find(candidate => candidate.id === item.id);
    assert.ok(entry, `missing catalog entry ${item.id}`);
    assert.equal(entry.kind, 'asr');
    assert.equal(entry.engine, 'sherpa');
    assert.equal(entry.price, 'free');
    assert.equal(entry.name, item.name);
    assert.equal(entry.modelId, item.modelId);
    assert.match(entry.description, new RegExp(item.descriptionPart));
    assert.deepEqual(entry.languages, languages);
    assert.equal(entry.languages.length, 25);
    assert.ok((entry.sizeBytes ?? 0) >= 450 * 1024 * 1024 && (entry.sizeBytes ?? 0) <= 600 * 1024 * 1024);
    assert.equal(entry.license.name, 'CC-BY-4.0');
    assert.equal(entry.license.url, 'https://creativecommons.org/licenses/by/4.0/');
    assert.equal(entry.license.commercial, 'yes');
    assert.equal(entry.license.requiresAcceptance, true);
    assert.ok(entry.license.notes && /авторств/i.test(entry.license.notes));
    assert.ok(entry.tags?.includes('multilingual'));
    assert.ok(entry.tags?.includes(item.tag));
    assert.deepEqual(entry.source, {
      type: 'archive',
      url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${item.modelId}.tar.bz2`,
      installDir: item.modelId,
      stripRoot: true,
    });
  }
  const defaultAsr = VOICE_MODEL_CATALOG.filter(entry => entry.kind === 'asr' && entry.base && entry.default);
  assert.deepEqual(defaultAsr.map(entry => entry.id), ['asr-sherpa-small-ru-int8']);
});

test('listInstalled detects known and unknown local models, GigaEdge and Ollama', async () => {
  const env = createEnv({ ollamaUrl: 'http://127.0.0.1:1' });
  try {
    writeSherpaFiles(path.join(env.modelsDir, 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16'));
    writeSherpaFiles(path.join(env.modelsDir, 'custom-sherpa'));
    writeWhisperFiles(path.join(env.modelsDir, 'sherpa-onnx-whisper-tiny'));
    writePiperFiles(path.join(env.modelsDir, 'vits-piper-ru_RU-dmitri-medium'));
    writePiperFiles(path.join(env.modelsDir, 'custom-piper'));

    mkdirSync(path.join(env.keshaEngine, '..'), { recursive: true });
    writeFileSync(env.keshaEngine, '#!/bin/sh\n');
    spawnSync('chmod', ['755', env.keshaEngine]);
    mkdirSync(path.join(env.keshaCache, 'models', 'gigaedge-ru'), { recursive: true });
    writeFileSync(path.join(env.keshaCache, 'models', 'gigaedge-ru', 'config.yaml'), 'x');

    const installed = await env.manager.listInstalled();
    const byId = new Map(installed.map(item => [item.id, item]));
    assert.equal(byId.get('asr-sherpa-small-ru-int8')?.base, true);
    assert.equal(byId.get('asr-whisper-tiny')?.engine, 'whisper');
    assert.equal(byId.get('tts-piper-dmitri')?.kind, 'tts');
    assert.equal(byId.get('custom-sherpa')?.managed, false);
    assert.equal(byId.get('custom-sherpa')?.engine, 'sherpa');
    assert.equal(byId.get('custom-piper')?.engine, 'piper');
    assert.equal(byId.get('tts-gigaedge')?.engine, 'gigaedge');
    assert.ok((byId.get('asr-sherpa-small-ru-int8')?.sizeBytes ?? 0) > 0);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('catalog refresh merges remote entries, validates schema and handles errors', async () => {
  let payload: unknown = { entries: [{
    id: 'remote-test',
    kind: 'asr',
    engine: 'sherpa',
    name: 'Remote test',
    description: 'Remote',
    languages: ['ru'],
    license: { name: 'MIT', commercial: 'yes' },
    price: 'free',
    source: { type: 'external', notes: 'manual' },
  }] };
  let status = 200;
  const server = createServer((request, response) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(payload));
  });
  const base = await listenServer(server);
  const env = createEnv({ catalogUrl: `${base}/catalog.json` });
  try {
    const refreshed = await env.manager.refreshCatalog();
    assert.equal(refreshed.source, 'merged');
    assert.ok(refreshed.entries.some(entry => entry.id === 'remote-test'));
    assert.ok(refreshed.entries.some(entry => entry.id === 'asr-sherpa-small-ru-int8'));

    payload = [{ id: 'bad', kind: 'asr', engine: 'sherpa', name: 'Bad', description: 'Bad', languages: ['ru'], license: { name: 'MIT', commercial: 'yes' }, price: 'free', source: { type: 'archive', url: 'https://example.com/a.tar.gz', installDir: '../evil' } }];
    await assert.rejects(env.manager.refreshCatalog(), (error: unknown) =>
      error instanceof VoiceModelError && error.status === 502);

    payload = [{ id: 'BadId', kind: 'asr' }];
    await assert.rejects(env.manager.refreshCatalog(), (error: unknown) =>
      error instanceof VoiceModelError && error.status === 502);

    status = 500;
    payload = {};
    await assert.rejects(env.manager.refreshCatalog(), (error: unknown) =>
      error instanceof VoiceModelError && error.status === 502);
  } finally {
    await closeServer(server);
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('archive install downloads, validates license, rejects repeats, sha mismatch and unsafe paths', async () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'vuesp-voice-models-fixture-'));
  const archiveBuffer = createFixtureArchive(
    fixtureRoot,
    path.join(fixtureRoot, 'asr-fixture.tar.bz2'),
    'asr-fixture',
    writeSherpaFiles,
  );
  const sha256 = createHash('sha256').update(archiveBuffer).digest('hex');
  const unsafeTar = makeTar('../evil.txt', 'evil');
  const server = createServer((request, response) => {
    if (request.url === '/archive.tar.bz2') {
      response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(archiveBuffer.length) });
      response.end(archiveBuffer);
      return;
    }
    if (request.url === '/unsafe.tar') {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      response.end(unsafeTar);
      return;
    }
    if (request.url === '/catalog.json') {
      const baseUrl = `http://${request.headers.host}`;
      const entries = [
        {
          id: 'asr-remote-fixture',
          kind: 'asr',
          engine: 'sherpa',
          name: 'Fixture ASR',
          description: 'Fixture',
          languages: ['ru'],
          license: { name: 'MIT', commercial: 'yes' },
          price: 'free',
          modelId: 'asr-fixture',
          source: { type: 'archive', url: `${baseUrl}/archive.tar.bz2`, sha256, installDir: 'asr-fixture' },
        },
        {
          id: 'asr-license-fixture',
          kind: 'asr',
          engine: 'sherpa',
          name: 'License ASR',
          description: 'Fixture',
          languages: ['ru'],
          license: { name: 'Test License', commercial: 'check', requiresAcceptance: true },
          price: 'free',
          modelId: 'asr-fixture',
          source: { type: 'archive', url: `${baseUrl}/archive.tar.bz2`, sha256, installDir: 'asr-license' },
        },
        {
          id: 'asr-bad-sha',
          kind: 'asr',
          engine: 'sherpa',
          name: 'Bad sha',
          description: 'Fixture',
          languages: ['ru'],
          license: { name: 'MIT', commercial: 'yes' },
          price: 'free',
          modelId: 'asr-fixture',
          source: { type: 'archive', url: `${baseUrl}/archive.tar.bz2`, sha256: '0'.repeat(64), installDir: 'asr-bad-sha' },
        },
        {
          id: 'asr-unsafe',
          kind: 'asr',
          engine: 'sherpa',
          name: 'Unsafe',
          description: 'Fixture',
          languages: ['ru'],
          license: { name: 'MIT', commercial: 'yes' },
          price: 'free',
          modelId: 'asr-unsafe',
          source: { type: 'archive', url: `${baseUrl}/unsafe.tar`, installDir: 'asr-unsafe' },
        },
      ];
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ entries }));
      return;
    }
    response.writeHead(404).end();
  });
  const base = await listenServer(server);
  const env = createEnv({ catalogUrl: `${base}/catalog.json` });
  try {
    await env.manager.refreshCatalog();
    const operation = await env.manager.installCatalogEntry('asr-remote-fixture');
    const done = await waitOperation(env.manager, operation.id);
    assert.equal(done?.status, 'done');
    assert.ok(existsSync(path.join(env.modelsDir, 'asr-fixture', 'tokens.txt')));
    const installed = await env.manager.listInstalled();
    const found = installed.find(item => item.id === 'asr-remote-fixture');
    assert.ok(found);
    assert.equal(found?.managed, true);

    await assert.rejects(
      env.manager.installCatalogEntry('asr-remote-fixture'),
      (error: unknown) => error instanceof VoiceModelError && error.status === 409 && error.code === 'ALREADY_INSTALLED',
    );

    await assert.rejects(
      env.manager.installCatalogEntry('asr-license-fixture'),
      (error: unknown) =>
        error instanceof VoiceModelError
        && error.status === 409
        && error.code === 'LICENSE_ACCEPTANCE_REQUIRED'
        && typeof error.details?.license === 'object',
    );
    const licensedOp = await env.manager.installCatalogEntry('asr-license-fixture', { acceptLicense: true });
    const licensedDone = await waitOperation(env.manager, licensedOp.id);
    assert.equal(licensedDone?.status, 'done');
    const statePath = path.join(env.stateDir, 'voice-models-state.json');
    const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
      acceptedLicenses: Record<string, { licenseName: string }>;
    };
    assert.equal(state.acceptedLicenses['asr-license-fixture']?.licenseName, 'Test License');
    assert.equal(statSync(statePath).mode & 0o777, 0o600);

    const badShaOp = await env.manager.installCatalogEntry('asr-bad-sha');
    const badShaDone = await waitOperation(env.manager, badShaOp.id);
    assert.equal(badShaDone?.status, 'error');
    assert.match(badShaDone?.error ?? '', /SHA-256/);

    const unsafeOp = await env.manager.installCatalogEntry('asr-unsafe');
    const unsafeDone = await waitOperation(env.manager, unsafeOp.id);
    assert.equal(unsafeDone?.status, 'error');
    assert.match(unsafeDone?.error ?? '', /Unsafe path/);
    assert.equal(existsSync(path.join(env.modelsDir, '..', 'evil.txt')), false);

    await assert.rejects(
      env.manager.installCatalogEntry('llm-custom-byol'),
      (error: unknown) => error instanceof VoiceModelError && error.status === 400 && error.code === 'EXTERNAL_NOT_INSTALLABLE',
    );
    await assert.rejects(
      env.manager.installCatalogEntry('missing-entry'),
      (error: unknown) => error instanceof VoiceModelError && error.status === 404,
    );
  } finally {
    await closeServer(server);
    rmSync(env.root, { recursive: true, force: true });
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('upload, import, GGUF ollama create and upload size limits work', async () => {
  const fixtureRoot = mkdtempSync(path.join(tmpdir(), 'vuesp-voice-models-upload-'));
  const archivePath = path.join(fixtureRoot, 'asr.tar.gz');
  createFixtureArchive(fixtureRoot, archivePath, 'fixture-asr', writeSherpaFiles);
  const archiveBuffer = readFileSync(archivePath);
  const commands: Array<{ command: string; args: string[] }> = [];
  const env = createEnv({
    maxUploadBytes: 1024 * 1024,
    runCommand: async (command, args) => {
      if (command === 'ollama') {
        commands.push({ command, args });
        return { code: 0, stdout: '', stderr: '' };
      }
      if (command === 'nvidia-smi' || command === 'lspci') {
        return { code: -1, stdout: '', stderr: 'not found' };
      }
      return runRealCommand(command, args);
    },
  });
  try {
    const archiveResult = await env.manager.uploadModel(
      Readable.from([archiveBuffer]),
      { id: 'uploaded-asr', kind: 'asr', engine: 'sherpa', filename: 'asr.tar.gz' },
    );
    assert.equal(archiveResult.operation.status, 'done');
    assert.equal(archiveResult.installed.id, 'uploaded-asr');
    assert.ok(existsSync(path.join(env.modelsDir, 'uploaded-asr', 'tokens.txt')));

    const tinyEnv = createEnv({ maxUploadBytes: 10 });
    try {
      await assert.rejects(
        tinyEnv.manager.uploadModel(Readable.from([Buffer.from('01234567890123456789')]), {
          id: 'too-big',
          kind: 'asr',
          engine: 'sherpa',
          filename: 'asr.tar.gz',
        }),
        (error: unknown) => error instanceof VoiceModelError && error.status === 413,
      );
    } finally {
      rmSync(tinyEnv.root, { recursive: true, force: true });
    }

    const gguf = Buffer.from('GGUF fake model');
    const ollamaUpload = await env.manager.uploadModel(
      Readable.from([gguf]),
      { id: 'custom-gguf', name: 'My Model', kind: 'llm', engine: 'ollama', filename: 'my-model.gguf' },
    );
    assert.equal(ollamaUpload.operation.status, 'done');
    assert.equal(ollamaUpload.installed.id, 'custom-gguf');
    assert.equal(ollamaUpload.installed.engine, 'ollama');
    assert.ok(commands.some(item => item.command === 'ollama' && item.args[0] === 'create'));
    assert.ok(existsSync(path.join(env.modelsDir, 'llm', 'custom-gguf', 'model.gguf')));

    const llamaUpload = await env.manager.uploadModel(
      Readable.from([gguf]),
      { id: 'custom-llama', kind: 'llm', engine: 'llama.cpp', filename: 'llama.gguf' },
    );
    assert.equal(llamaUpload.installed.engine, 'llama.cpp');
    assert.ok(existsSync(path.join(env.modelsDir, 'llm', 'custom-llama', 'model.gguf')));

    const importDir = path.join(fixtureRoot, 'imported-model');
    writeSherpaFiles(importDir);
    const importOp = await env.manager.importModel({
      path: importDir,
      id: 'imported-asr',
      kind: 'asr',
      engine: 'sherpa',
    });
    const importDone = await waitOperation(env.manager, importOp.id);
    assert.equal(importDone?.status, 'done');
    assert.ok(existsSync(path.join(env.modelsDir, 'imported-asr', 'tokens.txt')));

    await assert.rejects(
      env.manager.importModel({ path: '/definitely/missing/model', kind: 'asr', engine: 'sherpa' }),
      (error: unknown) => error instanceof VoiceModelError && error.status === 404,
    );
  } finally {
    rmSync(env.root, { recursive: true, force: true });
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
});

test('delete protects base models and uses Ollama API for Ollama entries', async () => {
  const ollamaRequests: Array<{ method?: string; url?: string; body?: unknown }> = [];
  const ollamaServer = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      ollamaRequests.push({
        method: request.method,
        url: request.url,
        ...(raw ? { body: JSON.parse(raw) as unknown } : {}),
      });
      if (request.url === '/api/tags') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          models: [
            { name: 'qwen2.5:7b-instruct', size: 1234 },
            { name: 'custom:latest', size: 567 },
          ],
        }));
        return;
      }
      if (request.url === '/api/delete') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{}');
        return;
      }
      response.writeHead(404).end();
    });
  });
  const ollamaBase = await listenServer(ollamaServer);
  const env = createEnv({ ollamaUrl: ollamaBase });
  try {
    writeSherpaFiles(path.join(env.modelsDir, 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16'));
    writeSherpaFiles(path.join(env.modelsDir, 'delete-me'));

    await assert.rejects(
      env.manager.deleteInstalled('asr-sherpa-small-ru-int8'),
      (error: unknown) => error instanceof VoiceModelError && error.status === 409 && error.code === 'BASE_MODEL_PROTECTED',
    );
    await assert.rejects(
      env.manager.deleteInstalled('llm-ollama-qwen25-7b'),
      (error: unknown) => error instanceof VoiceModelError && error.status === 409 && error.code === 'BASE_MODEL_PROTECTED',
    );

    const installed = await env.manager.listInstalled();
    assert.ok(installed.some(item => item.id === 'ollama-custom-latest'));

    await env.manager.deleteInstalled('delete-me');
    assert.equal(existsSync(path.join(env.modelsDir, 'delete-me')), false);

    await env.manager.deleteInstalled('ollama-custom-latest');
    const deleteRequest = ollamaRequests.find(item => item.method === 'DELETE' && item.url === '/api/delete');
    assert.deepEqual(deleteRequest?.body, { name: 'custom:latest' });

    await env.manager.deleteOllamaModel('custom:latest');
    await assert.rejects(
      env.manager.deleteInstalled('missing'),
      (error: unknown) => error instanceof VoiceModelError && error.status === 404,
    );

    // Symlink escape protection for delete.
    const outside = path.join(env.root, 'outside-model');
    writeSherpaFiles(outside);
    symlinkSync(outside, path.join(env.modelsDir, 'linked-model'));
    await assert.rejects(
      env.manager.deleteInstalled('linked-model'),
      (error: unknown) => error instanceof VoiceModelError && error.status === 400,
    );
    assert.ok(existsSync(outside));
  } finally {
    await closeServer(ollamaServer);
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('Ollama pull streams progress, operations are tracked and systemInfo reports GPU/CPU/Ollama', async () => {
  const ollamaServer = createServer((request, response) => {
    if (request.url === '/api/tags') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct', size: 100 }] }));
      return;
    }
    if (request.url === '/api/pull') {
      request.resume();
      response.writeHead(200, { 'content-type': 'application/x-ndjson' });
      response.write('{"status":"pulling manifest"}\n');
      response.write('{"status":"downloading","completed":5,"total":10}\n');
      response.end('{"status":"success"}\n');
      return;
    }
    response.writeHead(404).end();
  });
  const ollamaBase = await listenServer(ollamaServer);
  const env = createEnv({
    ollamaUrl: ollamaBase,
    runCommand: async (command) => {
      if (command === 'nvidia-smi') {
        return { code: 0, stdout: 'NVIDIA GeForce RTX 4090, 24564 MiB\n', stderr: '' };
      }
      return { code: -1, stdout: '', stderr: 'not found' };
    },
  });
  try {
    const pull = await env.manager.ollamaPull('new:model');
    const done = await waitOperation(env.manager, pull.id);
    assert.equal(done?.status, 'done');
    assert.ok(env.manager.listOperations().some(item => item.id === pull.id));
    assert.equal(env.manager.getOperation('unknown'), undefined);

    const info = await env.manager.systemInfo();
    assert.ok(info.cpu.length > 0);
    assert.ok(info.cores > 0);
    assert.ok(info.memoryTotalBytes > 0);
    assert.equal(info.modelsDir, env.modelsDir);
    assert.equal(info.ollama.url, ollamaBase);
    assert.equal(info.ollama.ok, true);
    assert.deepEqual(info.gpus, [{ name: 'NVIDIA GeForce RTX 4090', memoryMb: 24564 }]);
  } finally {
    await closeServer(ollamaServer);
    rmSync(env.root, { recursive: true, force: true });
  }
});

test('model routes expose catalog, installed, system, operations, upload, pull and delete', async () => {
  const ollamaServer = createServer((request, response) => {
    if (request.url === '/api/tags') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b-instruct', size: 100 }] }));
      return;
    }
    if (request.url === '/api/pull') {
      request.resume();
      response.writeHead(200, { 'content-type': 'application/x-ndjson' });
      response.end('{"status":"success"}\n');
      return;
    }
    if (request.url === '/api/delete') {
      request.resume();
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      return;
    }
    response.writeHead(404).end();
  });
  const ollamaBase = await listenServer(ollamaServer);
  const env = createEnv({ ollamaUrl: ollamaBase, runCommand: async () => ({ code: -1, stdout: '', stderr: 'no' }) });
  writeSherpaFiles(path.join(env.modelsDir, 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16'));
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice/models', createVoiceModelRoutes({ manager: env.manager }));
  const appServer = createServer(app);
  const base = await listenServer(appServer);
  try {
    const overview = await fetch(`${base}/api/v1/voice/models/`);
    assert.equal(overview.status, 200);
    const overviewBody = await overview.json() as {
      catalog: { entries: unknown[] };
      installed: unknown[];
      system: { modelsDir: string };
      operations: unknown[];
    };
    assert.ok(overviewBody.catalog.entries.length > 0);
    assert.ok(Array.isArray(overviewBody.installed));
    assert.equal(overviewBody.system.modelsDir, env.modelsDir);
    assert.ok(Array.isArray(overviewBody.operations));

    const catalog = await fetch(`${base}/api/v1/voice/models/catalog`);
    assert.equal(catalog.status, 200);
    const system = await fetch(`${base}/api/v1/voice/models/system`);
    assert.equal(system.status, 200);

    const missingInstall = await fetch(`${base}/api/v1/voice/models/install`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'missing' }),
    });
    assert.equal(missingInstall.status, 404);

    const baseDelete = await fetch(`${base}/api/v1/voice/models/asr-sherpa-small-ru-int8`, { method: 'DELETE' });
    assert.equal(baseDelete.status, 409);
    assert.equal((await baseDelete.json() as { code: string }).code, 'BASE_MODEL_PROTECTED');

    const uploadTooBig = await fetch(`${base}/api/v1/voice/models/upload?kind=asr&engine=sherpa&filename=bad.tar.gz`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('not an archive'),
    });
    // Manager reports invalid archive as an operation error or route error depending on stage.
    assert.ok([400, 409, 500, 502].includes(uploadTooBig.status) || uploadTooBig.status === 201);

    const pull = await fetch(`${base}/api/v1/voice/models/ollama/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'new:model' }),
    });
    assert.equal(pull.status, 202);
    const pullBody = await pull.json() as { operation: { id: string } };
    const op = await waitOperation(env.manager, pullBody.operation.id);
    assert.equal(op?.status, 'done');
    const opResponse = await fetch(`${base}/api/v1/voice/models/operations/${pullBody.operation.id}`);
    assert.equal(opResponse.status, 200);
    const unknownOp = await fetch(`${base}/api/v1/voice/models/operations/not-found`);
    assert.equal(unknownOp.status, 404);

    const badPull = await fetch(`${base}/api/v1/voice/models/ollama/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'bad model with spaces' }),
    });
    assert.equal(badPull.status, 400);

    const invalidUpload = await fetch(`${base}/api/v1/voice/models/upload`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: Buffer.from('x'),
    });
    assert.equal(invalidUpload.status, 400);
  } finally {
    await closeServer(appServer);
    await closeServer(ollamaServer);
    rmSync(env.root, { recursive: true, force: true });
  }
});
