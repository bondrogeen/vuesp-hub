import assert from 'node:assert/strict';
import { test } from 'node:test';

import { VOICE_MODEL_CATALOG, type IVoiceModelCatalogEntry, type IVoiceModelInstalled, type IVoiceModelOperation } from '@root/shared/voiceModels.ts';
import { ensureBaseVoiceModels } from '@server/modules/voice/baseModels.ts';
import { VoiceModelError, type IVoiceModelManager } from '@server/modules/voice/modelManager.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';

interface IFakeManagerOptions {
  catalog?: IVoiceModelCatalogEntry[];
  installed?: IVoiceModelInstalled[];
  operations?: IVoiceModelOperation[];
  install?: (id: string) => Promise<IVoiceModelOperation>;
}

const createOperation = (targetId: string): IVoiceModelOperation => ({
  id: `op-${targetId}`,
  type: 'install',
  targetId,
  status: 'running',
  startedAt: 1,
});

const createFakeManager = (options: IFakeManagerOptions = {}) => {
  const calls: string[] = [];
  const manager: IVoiceModelManager = {
    catalog: () => ({
      entries: options.catalog ?? VOICE_MODEL_CATALOG,
      updatedAt: '2026-12-29T00:00:00.000Z',
      source: 'builtin',
    }),
    refreshCatalog: async () => manager.catalog(),
    listInstalled: async () => options.installed ?? [],
    systemInfo: async () => {
      throw new Error('not used');
    },
    installCatalogEntry: async id => {
      calls.push(id);
      if (options.install) return options.install(id);
      return createOperation(id);
    },
    installFromUrl: async () => {
      throw new Error('not used');
    },
    uploadModel: async () => {
      throw new Error('not used');
    },
    importModel: async () => {
      throw new Error('not used');
    },
    deleteInstalled: async () => {},
    deleteOllamaModel: async () => {},
    ollamaPull: async () => {
      throw new Error('not used');
    },
    getOperation: () => undefined,
    listOperations: () => options.operations ?? [],
  };
  return { manager, calls };
};

test('ensureBaseVoiceModels starts default sherpa ASR and TTS base models', async () => {
  const settings = createVoiceSettings();
  const { manager, calls } = createFakeManager();
  const started = await ensureBaseVoiceModels({ settings, manager });
  assert.deepEqual(calls, ['asr-sherpa-small-ru-int8', 'tts-piper-dmitri']);
  assert.deepEqual(started, ['asr-sherpa-small-ru-int8', 'tts-piper-dmitri']);
});

test('ensureBaseVoiceModels skips installed, non-base, acceptance-required and non-sherpa models', async () => {
  const settings = createVoiceSettings();
  const installedAll = createFakeManager({
    installed: [
      {
        id: 'asr-sherpa-small-ru-int8',
        kind: 'asr',
        engine: 'sherpa',
        name: 'ASR',
        modelId: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
        sizeBytes: 1,
      },
      {
        id: 'tts-piper-dmitri',
        kind: 'tts',
        engine: 'piper',
        name: 'TTS',
        modelId: 'vits-piper-ru_RU-dmitri-medium',
        sizeBytes: 1,
      },
    ],
  });
  assert.deepEqual(await ensureBaseVoiceModels({ settings, manager: installedAll.manager }), []);
  assert.deepEqual(installedAll.calls, []);

  const nonBase = createFakeManager();
  settings.save({ asr: { model: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16' } });
  assert.deepEqual(await ensureBaseVoiceModels({ settings, manager: nonBase.manager }), ['tts-piper-dmitri']);

  const acceptance = createFakeManager();
  settings.save({
    asr: { provider: 'openai', model: 'whisper-1' },
    tts: { provider: 'sherpa', model: 'vits-piper-ru_RU-irina-medium' },
  });
  assert.deepEqual(await ensureBaseVoiceModels({ settings, manager: acceptance.manager }), []);
  assert.deepEqual(acceptance.calls, []);

  const gigaedge = createFakeManager();
  settings.save({
    asr: { provider: 'sherpa', model: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16' },
    tts: { provider: 'gigaedge', model: 'gigaedge-ru' },
  });
  assert.deepEqual(await ensureBaseVoiceModels({ settings, manager: gigaedge.manager }), ['asr-sherpa-small-ru-int8']);
});

test('ensureBaseVoiceModels ignores already-installed and license errors and survives install failures', async () => {
  const settings = createVoiceSettings();
  const { manager } = createFakeManager({
    install: async id => {
      if (id === 'asr-sherpa-small-ru-int8') {
        throw new VoiceModelError(409, 'Model is already installed', 'ALREADY_INSTALLED');
      }
      throw new Error('network is down');
    },
  });
  assert.deepEqual(await ensureBaseVoiceModels({ settings, manager }), []);
});

test('ensureBaseVoiceModels deduplicates concurrent calls and skips running installs', async () => {
  const settings = createVoiceSettings();
  let release: (() => void) | undefined;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const first = createFakeManager({
    install: async id => {
      await gate;
      return createOperation(id);
    },
  });
  const pending = ensureBaseVoiceModels({ settings, manager: first.manager });
  const duplicate = ensureBaseVoiceModels({ settings, manager: first.manager });
  assert.deepEqual(await duplicate, []);
  release?.();
  assert.deepEqual(await pending, ['asr-sherpa-small-ru-int8', 'tts-piper-dmitri']);
  assert.deepEqual(first.calls, ['asr-sherpa-small-ru-int8', 'tts-piper-dmitri']);

  const running = createFakeManager({
    operations: [{
      ...createOperation('asr-sherpa-small-ru-int8'),
    }],
  });
  assert.deepEqual(await ensureBaseVoiceModels({ settings, manager: running.manager }), ['tts-piper-dmitri']);
  assert.deepEqual(running.calls, ['tts-piper-dmitri']);
});
