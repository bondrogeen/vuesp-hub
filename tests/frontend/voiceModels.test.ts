import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCompile } from '@intlify/message-compiler';

import { VOICE_MODEL_CATALOG } from '@root/shared/voiceModels.ts';
import type {
  IVoiceModelCatalogEntry,
  IVoiceModelInstalled,
  IVoiceModelOperation,
} from '@root/shared/voiceModels.ts';
import { parseApiErrorBody } from '@/utils/helpers.ts';
import {
  VOICE_MODEL_ENGINES_BY_KIND,
  VOICE_MODEL_SOURCE_MODES,
  buildUploadQuery,
  catalogEntryTargetIds,
  defaultVoiceEngineForKind,
  filterModelsByKind,
  groupModelsByKind,
  findInstalledForCatalogEntry,
  findInstalledVoiceModel,
  findLatestFailedOperation,
  findRunningOperation,
  formatBytes,
  getCatalogModelAction,
  isCatalogModelInstalled,
  operationPercent,
  parsePiperVoiceModelId,
  resolveVoiceEngineForKind,
  uploadProgressPercent,
  voiceCommercialLabelKey,
  voiceEngineLabelKey,
  voiceEngineValuesForKind,
  voiceKindLabelKey,
  voiceModelErrorKey,
  voiceOperationStatusLabelKey,
  voiceOperationTypeLabelKey,
  voicePriceLabelKey,
  voiceSourceModeLabelKey,
} from '@/utils/voiceModels.ts';
import ru from '@/i18n/locales/ru.ts';
import en from '@/i18n/locales/en.ts';

const MB = 1024 * 1024;
const GB = 1024 * MB;

const findCatalog = (id: string): IVoiceModelCatalogEntry => {
  const entry = VOICE_MODEL_CATALOG.find(item => item.id === id);
  assert.ok(entry, `catalog entry ${id} must exist`);
  return entry;
};

const collectStrings = (value: unknown, prefix: string, out: Record<string, string>): void => {
  if (typeof value === 'string') {
    out[prefix] = value;
    return;
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    for (const [key, nested] of Object.entries(value)) {
      collectStrings(nested, prefix ? `${prefix}.${key}` : key, out);
    }
  }
};

test('formatBytes formats B/KB/MB/GB values', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(undefined), '0 B');
  assert.equal(formatBytes(Number.NaN), '0 B');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
  assert.equal(formatBytes(80 * MB), '80 MB');
  assert.equal(formatBytes(167 * MB), '167 MB');
  assert.equal(formatBytes(4.7 * GB), '4.7 GB');
});

test('engine options are valid per kind and resolve invalid combinations', () => {
  assert.deepEqual(VOICE_MODEL_ENGINES_BY_KIND.asr, ['sherpa', 'whisper']);
  assert.deepEqual(VOICE_MODEL_ENGINES_BY_KIND.tts, ['piper', 'gigaedge']);
  assert.deepEqual(VOICE_MODEL_ENGINES_BY_KIND.llm, ['ollama', 'llama.cpp']);
  assert.deepEqual(voiceEngineValuesForKind('asr'), ['sherpa', 'whisper']);
  assert.equal(defaultVoiceEngineForKind('asr'), 'sherpa');
  assert.equal(defaultVoiceEngineForKind('tts'), 'piper');
  assert.equal(defaultVoiceEngineForKind('llm'), 'ollama');
  assert.equal(resolveVoiceEngineForKind('tts', 'sherpa'), 'piper');
  assert.equal(resolveVoiceEngineForKind('tts', 'gigaedge'), 'gigaedge');
  assert.equal(resolveVoiceEngineForKind('llm', 'openai-compatible'), 'ollama');
  assert.equal(resolveVoiceEngineForKind('asr', 'whisper'), 'whisper');
});

test('parsePiperVoiceModelId extracts known piper voice names only', () => {
  assert.equal(parsePiperVoiceModelId('vits-piper-ru_RU-dmitri-medium'), 'dmitri');
  assert.equal(parsePiperVoiceModelId('vits-piper-ru_RU-ruslan-medium'), 'ruslan');
  assert.equal(parsePiperVoiceModelId(' vits-piper-ru_RU-custom-voice-medium '), 'custom-voice');
  assert.equal(parsePiperVoiceModelId('sherpa-onnx-whisper-tiny'), null);
  assert.equal(parsePiperVoiceModelId(''), null);
});

test('findInstalledVoiceModel matches kind and modelId or id', () => {
  const installed: IVoiceModelInstalled[] = [
    {
      id: 'tts-piper-dmitri',
      kind: 'tts',
      engine: 'piper',
      name: 'Piper RU — dmitri',
      modelId: 'vits-piper-ru_RU-dmitri-medium',
      sizeBytes: 1,
    },
    {
      id: 'asr-sherpa-small-ru-int8',
      kind: 'asr',
      engine: 'sherpa',
      name: 'Zipformer',
      modelId: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
      sizeBytes: 1,
    },
  ];
  assert.equal(
    findInstalledVoiceModel(installed, 'tts', 'vits-piper-ru_RU-dmitri-medium')?.id,
    'tts-piper-dmitri',
  );
  assert.equal(findInstalledVoiceModel(installed, 'tts', 'tts-piper-dmitri')?.id, 'tts-piper-dmitri');
  assert.equal(
    findInstalledVoiceModel(installed, 'tts', 'vits-piper-ru_RU-ruslan-medium'),
    undefined,
  );
  assert.equal(
    findInstalledVoiceModel(installed, 'asr', 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16')?.id,
    'asr-sherpa-small-ru-int8',
  );
  assert.equal(findInstalledVoiceModel(installed, 'asr', 'vits-piper-ru_RU-dmitri-medium'), undefined);
});

test('filters and groups installed and catalog models by kind tabs', () => {
  const entries = [
    findCatalog('asr-sherpa-small-ru-int8'),
    findCatalog('tts-piper-dmitri'),
    findCatalog('llm-ollama-qwen25-7b'),
    findCatalog('llm-custom-byol'),
  ];
  assert.equal(filterModelsByKind(entries, 'all').length, 4);
  assert.deepEqual(filterModelsByKind(entries, 'asr').map(entry => entry.id), ['asr-sherpa-small-ru-int8']);
  assert.deepEqual(filterModelsByKind(entries, 'tts').map(entry => entry.id), ['tts-piper-dmitri']);
  assert.deepEqual(filterModelsByKind(entries, 'llm').map(entry => entry.id), ['llm-ollama-qwen25-7b', 'llm-custom-byol']);

  const groups = groupModelsByKind(entries);
  assert.deepEqual(Object.keys(groups), ['asr', 'tts', 'llm']);
  assert.deepEqual(groups.asr.map(entry => entry.id), ['asr-sherpa-small-ru-int8']);
  assert.deepEqual(groups.tts.map(entry => entry.id), ['tts-piper-dmitri']);
  assert.deepEqual(groups.llm.map(entry => entry.id), ['llm-ollama-qwen25-7b', 'llm-custom-byol']);
  assert.deepEqual(groupModelsByKind([]), { asr: [], tts: [], llm: [] });
});

test('catalog entries match installed models by id, modelId and Ollama name', () => {
  const sherpaEntry = findCatalog('asr-sherpa-small-ru-int8');
  const whisperEntry = findCatalog('asr-whisper-tiny');
  const qwenEntry = findCatalog('llm-ollama-qwen25-7b');
  const byolEntry = findCatalog('llm-custom-byol');

  const installed: IVoiceModelInstalled[] = [
    {
      id: 'asr-sherpa-small-ru-int8',
      kind: 'asr',
      engine: 'sherpa',
      name: 'Zipformer',
      modelId: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
      sizeBytes: 100,
      base: true,
      managed: true,
    },
    {
      id: 'custom-whisper-id',
      kind: 'asr',
      engine: 'whisper',
      name: 'Whisper tiny',
      modelId: 'sherpa-onnx-whisper-tiny',
      sizeBytes: 200,
    },
    {
      id: 'ollama-qwen-custom-id',
      kind: 'llm',
      engine: 'ollama',
      name: 'Qwen custom',
      modelId: 'qwen2.5:7b-instruct',
      ollamaName: 'qwen2.5:7b-instruct',
      sizeBytes: 300,
    },
  ];

  assert.equal(isCatalogModelInstalled(sherpaEntry, installed), true);
  assert.equal(findInstalledForCatalogEntry(whisperEntry, installed)?.id, 'custom-whisper-id');
  assert.equal(isCatalogModelInstalled(qwenEntry, installed), true);
  assert.equal(isCatalogModelInstalled(byolEntry, installed), false);

  const wrongKind: IVoiceModelInstalled = {
    id: 'some-id',
    kind: 'tts',
    engine: 'whisper',
    name: 'Wrong kind',
    modelId: 'sherpa-onnx-whisper-tiny',
    sizeBytes: 1,
  };
  assert.equal(isCatalogModelInstalled(whisperEntry, [wrongKind]), false);
});

test('catalog source actions and target ids depend on source type', () => {
  assert.equal(getCatalogModelAction(findCatalog('asr-sherpa-small-ru-int8')), 'install');
  assert.equal(getCatalogModelAction(findCatalog('asr-whisper-tiny')), 'install');
  assert.equal(getCatalogModelAction(findCatalog('tts-gigaedge')), 'install');
  assert.equal(getCatalogModelAction(findCatalog('llm-ollama-qwen25-7b')), 'pull');
  assert.equal(getCatalogModelAction(findCatalog('llm-custom-byol')), 'external');
  assert.equal(getCatalogModelAction(findCatalog('asr-custom-byol')), 'external');

  assert.deepEqual(catalogEntryTargetIds(findCatalog('asr-whisper-tiny')), ['asr-whisper-tiny']);
  assert.deepEqual(catalogEntryTargetIds(findCatalog('llm-ollama-qwen25-7b')), [
    'llm-ollama-qwen25-7b',
    'qwen2.5:7b-instruct',
  ]);
});

test('operations helpers compute progress and pick running/failed entries', () => {
  const baseOperation: IVoiceModelOperation = {
    id: 'op-1',
    type: 'install',
    targetId: 'asr-whisper-tiny',
    status: 'running',
    startedAt: 100,
    receivedBytes: 50,
    totalBytes: 200,
  };
  assert.equal(operationPercent(baseOperation), 25);
  assert.equal(operationPercent({ ...baseOperation, percent: 42.5 }), 42.5);
  assert.equal(operationPercent({ ...baseOperation, percent: 150 }), 100);
  assert.equal(operationPercent({ ...baseOperation, receivedBytes: undefined, totalBytes: undefined }), undefined);
  assert.equal(uploadProgressPercent({ loaded: 30, total: 60 }), 50);
  assert.equal(uploadProgressPercent({ loaded: 30 }), undefined);

  const operations: IVoiceModelOperation[] = [
    { ...baseOperation, id: 'done-op', status: 'done', startedAt: 300 },
    { ...baseOperation, id: 'error-op', status: 'error', startedAt: 200, error: 'failed' },
    baseOperation,
  ];
  assert.equal(findRunningOperation(operations, ['asr-whisper-tiny'])?.id, 'op-1');
  assert.equal(findRunningOperation(operations, ['other']), undefined);
  assert.equal(findLatestFailedOperation(operations, ['asr-whisper-tiny']), undefined);

  const failedLatest: IVoiceModelOperation[] = [
    { ...baseOperation, id: 'new-error', status: 'error', startedAt: 400 },
    { ...baseOperation, id: 'old-error', status: 'done', startedAt: 300 },
  ];
  assert.equal(findLatestFailedOperation(failedLatest, ['asr-whisper-tiny'])?.id, 'new-error');
});

test('upload query and label/error key helpers are stable', () => {
  assert.equal(
    buildUploadQuery({
      kind: 'llm',
      engine: 'ollama',
      filename: 'my model.gguf',
      id: 'my-model',
      acceptLicense: true,
    }),
    'kind=llm&engine=ollama&filename=my+model.gguf&id=my-model&acceptLicense=true',
  );
  assert.equal(buildUploadQuery({ kind: 'asr', engine: 'sherpa', filename: 'a.tar.gz' }), 'kind=asr&engine=sherpa&filename=a.tar.gz');

  assert.equal(voiceKindLabelKey('asr'), 'voice.pages.models.kinds.asr');
  assert.equal(voiceEngineLabelKey('llama.cpp'), 'voice.pages.models.engines.llamaCpp');
  assert.equal(voiceEngineLabelKey('openai-compatible'), 'voice.pages.models.engines.openaiCompatible');
  assert.equal(voiceEngineLabelKey('whisper'), 'voice.pages.models.engines.whisper');
  assert.equal(voicePriceLabelKey('byol'), 'voice.pages.models.prices.byol');
  assert.equal(voiceCommercialLabelKey('check'), 'voice.pages.models.licenses.commercial.check');
  assert.equal(voiceOperationTypeLabelKey('ollama-pull'), 'voice.pages.models.operations.types.ollamaPull');
  assert.equal(voiceOperationTypeLabelKey('import'), 'voice.pages.models.operations.types.import');
  assert.equal(voiceOperationStatusLabelKey('running'), 'voice.pages.models.operations.status.running');
  assert.deepEqual(VOICE_MODEL_SOURCE_MODES, ['file', 'url', 'path', 'ollama']);
  assert.equal(voiceSourceModeLabelKey('path'), 'voice.pages.models.add.sources.path');

  assert.equal(voiceModelErrorKey('LICENSE_ACCEPTANCE_REQUIRED'), 'voice.pages.models.errors.licenseRequired');
  assert.equal(voiceModelErrorKey('ALREADY_INSTALLED'), 'voice.pages.models.errors.alreadyInstalled');
  assert.equal(voiceModelErrorKey('BASE_MODEL_PROTECTED'), 'voice.pages.models.errors.baseProtected');
  assert.equal(voiceModelErrorKey('SOMETHING_ELSE'), undefined);
});

test('parseApiErrorBody keeps message, code and extra details', () => {
  assert.deepEqual(parseApiErrorBody({ error: 'License required', code: 'LICENSE_ACCEPTANCE_REQUIRED', license: { name: 'MIT' }, id: 'x' }), {
    message: 'License required',
    code: 'LICENSE_ACCEPTANCE_REQUIRED',
    details: { license: { name: 'MIT' }, id: 'x' },
  });
  assert.deepEqual(parseApiErrorBody({ error: { message: 'Nested' } }), { message: 'Nested' });
  assert.deepEqual(parseApiErrorBody(null), {});
  assert.deepEqual(parseApiErrorBody('text'), {});
});

test('voice model i18n keys match between ru/en and compile without message errors', () => {
  const ruModels: Record<string, string> = {};
  const enModels: Record<string, string> = {};
  collectStrings(ru.voice.pages.models, '', ruModels);
  collectStrings(en.voice.pages.models, '', enModels);
  assert.deepEqual(Object.keys(ruModels).sort(), Object.keys(enModels).sort());
  assert.ok(ru.voice.nav.models && en.voice.nav.models);
  assert.ok(ru.voice.pages.models.tabs.label && en.voice.pages.models.tabs.label);

  for (const [key, message] of [...Object.entries(ruModels), ...Object.entries(enModels)]) {
    const errors: string[] = [];
    baseCompile(message, {
      onError: error => {
        errors.push(`${error.message}`);
      },
    });
    assert.deepEqual(errors, [], `message ${key} must compile: ${message}`);
  }
});
