import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCompile } from '@intlify/message-compiler';

import ru from '@/i18n/locales/ru.ts';
import en from '@/i18n/locales/en.ts';

import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_PROVIDER_CATALOG,
  normalizeVoiceSettings,
  toPublicVoiceSettings,
  urlOrigin,
} from '@root/shared/voiceSettings.ts';
import {
  VOICE_ASR_KNOWN_URLS,
  VOICE_ASR_PROVIDER_DEFAULTS,
  VOICE_LLM_KNOWN_MODELS,
  VOICE_LLM_KNOWN_URLS,
  VOICE_LLM_PROVIDER_DEFAULTS,
  VOICE_TTS_KNOWN_URLS,
  VOICE_TTS_PROVIDER_DEFAULTS,
  buildVoiceSettingsPayload,
  checkVoiceSaveAvailability,
  clonePublicVoiceSettings,
  isLocalProviderUrl,
  parseDictionaryWords,
  resolveProviderModel,
  resolveProviderUrl,
  resolveVoiceConnectionStatus,
  serializeDictionaryWords,
  supportsAsrLanguage,
  voiceAsrLanguageOptions,
  voiceAsrLanguageOptionsForModel,
} from '@/utils/voiceSettings.ts';
import { VOICE_MODEL_CATALOG } from '@root/shared/voiceModels.ts';

test('buildVoiceSettingsPayload ignores api keys for local providers', () => {
  const settings = structuredClone(DEFAULT_VOICE_SETTINGS);
  settings.asr.apiKey = 'typed-asr';
  settings.asr.customWords = 'Vuesp';
  settings.asr.replacements = 'usp = Vuesp';
  settings.tts.apiKey = 'typed-tts';
  settings.tts.provider = 'gigaedge';
  settings.llm.provider = 'ollama';
  settings.llm.apiKey = 'typed-llm';

  const local = buildVoiceSettingsPayload(settings, { asr: true, tts: true, llm: true });
  assert.equal(local.asr.apiKey, '');
  assert.equal(local.asr.customWords, 'Vuesp');
  assert.equal(local.asr.replacements, 'usp = Vuesp');
  assert.equal(local.tts.apiKey, '');
  assert.equal(local.llm.apiKey, '');

  settings.asr.provider = 'openai';
  settings.tts.provider = 'openai';
  settings.llm.provider = 'openai';
  settings.asr.url = 'https://api.openai.com/v1';
  settings.tts.url = 'https://api.openai.com/v1';
  settings.llm.url = 'https://api.openai.com/v1';

  const openai = buildVoiceSettingsPayload(settings);
  assert.equal(openai.asr.apiKey, 'typed-asr');
  assert.equal(openai.tts.apiKey, 'typed-tts');
  assert.equal(openai.llm.apiKey, 'typed-llm');

  const clearing = buildVoiceSettingsPayload(settings, { asr: true, tts: true, llm: true });
  assert.equal(clearing.asr.apiKey, null);
  assert.equal(clearing.tts.apiKey, null);
  assert.equal(clearing.llm.apiKey, null);

  settings.asr.url = 'http://127.0.0.1:8000/v1';
  settings.tts.url = 'http://localhost:8080/v1';
  settings.llm.url = 'http://[::1]:11434/v1';
  const localOpenai = buildVoiceSettingsPayload(settings);
  assert.equal(localOpenai.asr.apiKey, '');
  assert.equal(localOpenai.tts.apiKey, '');
  assert.equal(localOpenai.llm.apiKey, '');
});

test('clonePublicVoiceSettings preserves apiKeyPreview for all sections', () => {
  const internal = normalizeVoiceSettings({
    asr: { provider: 'openai', url: 'https://api.openai.com/v1', apiKey: 'sk-asr-1234567890' },
    tts: { provider: 'openai', url: 'https://api.openai.com/v1', apiKey: 'sk-tts-1234567890' },
    llm: { provider: 'openai', url: 'https://api.openai.com/v1', apiKey: 'sk-llm-1234567890' },
  });
  const publicSettings = toPublicVoiceSettings(internal);
  const clone = clonePublicVoiceSettings(publicSettings);
  assert.equal(clone.asr.apiKeyPreview, `${'sk-as'}${'*'.repeat(12)}`);
  assert.equal(clone.tts.apiKeyPreview, `${'sk-tt'}${'*'.repeat(12)}`);
  assert.equal(clone.llm.apiKeyPreview, `${'sk-ll'}${'*'.repeat(12)}`);
  assert.equal(clone.asr.hasApiKey, true);
  assert.equal(clone.tts.hasApiKey, true);
  assert.equal(clone.llm.hasApiKey, true);
  assert.equal(clone.asr.apiKey, '');
  assert.equal(clone.tts.apiKey, '');
  assert.equal(clone.llm.apiKey, '');

  const missingPreview = clonePublicVoiceSettings(normalizeVoiceSettings({}));
  assert.equal(missingPreview.asr.apiKeyPreview, '');
  assert.equal(missingPreview.tts.apiKeyPreview, '');
  assert.equal(missingPreview.llm.apiKeyPreview, '');
});

test('buildVoiceSettingsPayload does not include apiKeyPreview', () => {
  const settings = clonePublicVoiceSettings(toPublicVoiceSettings(normalizeVoiceSettings({
    asr: { provider: 'openai', url: 'https://api.openai.com/v1', apiKey: 'sk-asr-1234567890' },
    tts: { provider: 'openai', url: 'https://api.openai.com/v1', apiKey: 'sk-tts-1234567890' },
    llm: { provider: 'openai', url: 'https://api.openai.com/v1', apiKey: 'sk-llm-1234567890' },
  })));
  settings.asr.apiKeyPreview = 'sk-as************';
  settings.tts.apiKeyPreview = 'sk-tt************';
  settings.llm.apiKeyPreview = 'sk-ll************';
  const payload = buildVoiceSettingsPayload(settings);
  assert.equal('apiKeyPreview' in payload.asr, false);
  assert.equal('apiKeyPreview' in payload.tts, false);
  assert.equal('apiKeyPreview' in payload.llm, false);
  assert.equal(JSON.stringify(payload).includes('apiKeyPreview'), false);
  assert.equal(payload.asr.apiKey, '');
  assert.equal(payload.tts.apiKey, '');
  assert.equal(payload.llm.apiKey, '');
});

test('urlOrigin normalizes origin and ignores path and case', () => {
  assert.equal(urlOrigin('https://API.DeepSeek.com/v1/extra/'), 'https://api.deepseek.com');
  assert.equal(urlOrigin('  http://127.0.0.1:11434/v1  '), 'http://127.0.0.1:11434');
  assert.equal(
    urlOrigin('http://127.0.0.1:11434/v1'),
    urlOrigin('http://127.0.0.1:11434/other'),
  );
  assert.notEqual(
    urlOrigin('http://127.0.0.1:11434/v1'),
    urlOrigin('http://127.0.0.1:11435/v1'),
  );
  assert.notEqual(
    urlOrigin('https://api.openai.com/v1'),
    urlOrigin('http://api.openai.com/v1'),
  );
  assert.equal(urlOrigin('not a url/'), 'not a url');
});

test('isLocalProviderUrl detects loopback hosts and ignores invalid URLs', () => {
  assert.equal(isLocalProviderUrl('http://localhost:8765'), true);
  assert.equal(isLocalProviderUrl('http://127.0.0.1:11434/v1'), true);
  assert.equal(isLocalProviderUrl('http://[::1]:8765/v1'), true);
  assert.equal(isLocalProviderUrl('http://0.0.0.0:8765'), true);
  assert.equal(isLocalProviderUrl('https://api.openai.com/v1'), false);
  assert.equal(isLocalProviderUrl('http://192.168.1.50:8765'), false);
  assert.equal(isLocalProviderUrl('not a url'), false);
  assert.equal(isLocalProviderUrl(''), false);
});

test('ASR catalog lists both zipformer models and GigaAM v4 ru-en', () => {
  const sherpa = VOICE_PROVIDER_CATALOG.asr.providers.find(provider => provider.value === 'sherpa');
  assert.ok(sherpa);
  assert.deepEqual(sherpa.models, [
    'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
    'sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16',
    'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28',
  ]);
});

test('TTS provider defaults use empty URLs for local engines and keep custom URLs', () => {
  assert.deepEqual(VOICE_TTS_PROVIDER_DEFAULTS.sherpa, {
    url: '',
    model: 'vits-piper-ru_RU-dmitri-medium',
    voice: 'dmitri',
    sampleRate: 22_050,
  });
  assert.deepEqual(VOICE_TTS_PROVIDER_DEFAULTS.gigaedge, {
    url: '',
    model: 'gigaedge-ru',
    voice: 'ru-giga-f01',
    sampleRate: 24_000,
  });
  assert.equal(VOICE_TTS_PROVIDER_DEFAULTS.openai.url, 'https://api.openai.com/v1');
  assert.equal(VOICE_TTS_PROVIDER_DEFAULTS.openai.model, '');
  assert.equal(VOICE_TTS_PROVIDER_DEFAULTS.openai.voice, 'alloy');
  assert.equal(VOICE_TTS_KNOWN_URLS.includes('http://127.0.0.1:8765'), false);

  assert.equal(
    resolveProviderUrl('https://api.openai.com/v1/', VOICE_TTS_PROVIDER_DEFAULTS.openai.url, VOICE_TTS_KNOWN_URLS),
    'https://api.openai.com/v1',
  );
  assert.equal(
    resolveProviderUrl('', VOICE_TTS_PROVIDER_DEFAULTS.openai.url, VOICE_TTS_KNOWN_URLS),
    'https://api.openai.com/v1',
  );
  assert.equal(
    resolveProviderUrl('http://127.0.0.1:8765', VOICE_TTS_PROVIDER_DEFAULTS.openai.url, VOICE_TTS_KNOWN_URLS),
    'http://127.0.0.1:8765',
  );
  // Local providers have no URL: switching to them clears any current value.
  assert.equal(
    resolveProviderUrl('http://127.0.0.1:8765/', VOICE_TTS_PROVIDER_DEFAULTS.gigaedge.url, VOICE_TTS_KNOWN_URLS),
    '',
  );
  assert.equal(
    resolveProviderUrl('', VOICE_TTS_PROVIDER_DEFAULTS.sherpa.url, VOICE_TTS_KNOWN_URLS),
    '',
  );
  assert.equal(
    resolveProviderUrl('https://api.openai.com/v1', VOICE_TTS_PROVIDER_DEFAULTS.sherpa.url, VOICE_TTS_KNOWN_URLS),
    '',
  );
  assert.equal(
    resolveProviderUrl('http://192.168.1.20:8765', VOICE_TTS_PROVIDER_DEFAULTS.openai.url, VOICE_TTS_KNOWN_URLS),
    'http://192.168.1.20:8765',
  );
});

test('ASR provider defaults use an empty local URL and keep custom OpenAI URLs', () => {
  assert.deepEqual(VOICE_ASR_PROVIDER_DEFAULTS.sherpa, {
    url: '',
    model: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
    language: 'ru',
  });
  assert.deepEqual(VOICE_ASR_PROVIDER_DEFAULTS.openai, {
    url: 'https://api.openai.com/v1',
    model: '',
    language: 'auto',
  });
  assert.equal(VOICE_ASR_KNOWN_URLS.includes('http://127.0.0.1:8765'), false);
  assert.equal(
    resolveProviderUrl('https://api.openai.com/v1/', VOICE_ASR_PROVIDER_DEFAULTS.openai.url, VOICE_ASR_KNOWN_URLS),
    'https://api.openai.com/v1',
  );
  assert.equal(
    resolveProviderUrl('http://127.0.0.1:8765', VOICE_ASR_PROVIDER_DEFAULTS.openai.url, VOICE_ASR_KNOWN_URLS),
    'http://127.0.0.1:8765',
  );
  assert.equal(
    resolveProviderUrl('http://custom-asr:9000', VOICE_ASR_PROVIDER_DEFAULTS.sherpa.url, VOICE_ASR_KNOWN_URLS),
    '',
  );
  assert.equal(
    resolveProviderUrl('https://api.openai.com/v1', VOICE_ASR_PROVIDER_DEFAULTS.sherpa.url, VOICE_ASR_KNOWN_URLS),
    '',
  );
});

test('LLM provider defaults recognize the local OpenAI-compatible Ollama URL', () => {
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, 'http://127.0.0.1:11434');
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.ollama.model, 'qwen2.5:7b-instruct');
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.openai.url, 'https://api.openai.com/v1');
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.openai.model, '');

  assert.equal(
    resolveProviderUrl('http://127.0.0.1:11434/v1', VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, VOICE_LLM_KNOWN_URLS),
    'http://127.0.0.1:11434',
  );
  assert.equal(
    resolveProviderUrl('http://127.0.0.1:11434', VOICE_LLM_PROVIDER_DEFAULTS.openai.url, VOICE_LLM_KNOWN_URLS),
    'https://api.openai.com/v1',
  );
  assert.equal(
    resolveProviderUrl('http://127.0.0.1:1234/v1', VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, VOICE_LLM_KNOWN_URLS),
    'http://127.0.0.1:11434',
  );
  assert.equal(
    resolveProviderUrl('https://api.deepseek.com/v1', VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, VOICE_LLM_KNOWN_URLS),
    'http://127.0.0.1:11434',
  );
  assert.equal(
    resolveProviderUrl('https://api.deepseek.com/v1/', VOICE_LLM_PROVIDER_DEFAULTS.openai.url, VOICE_LLM_KNOWN_URLS),
    'https://api.openai.com/v1',
  );
  assert.equal(
    resolveProviderUrl('https://llm.example.com/v1', VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, VOICE_LLM_KNOWN_URLS),
    'https://llm.example.com/v1',
  );
  assert.equal(
    resolveProviderUrl('https://custom.deepseek.example/v1', VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, VOICE_LLM_KNOWN_URLS),
    'https://custom.deepseek.example/v1',
  );

  assert.equal(
    resolveProviderModel('qwen2.5:7b-instruct', VOICE_LLM_PROVIDER_DEFAULTS.openai.model, VOICE_LLM_KNOWN_MODELS),
    '',
  );
  assert.equal(
    resolveProviderModel('', VOICE_LLM_PROVIDER_DEFAULTS.openai.model, VOICE_LLM_KNOWN_MODELS),
    '',
  );
  assert.equal(
    resolveProviderModel('custom-model:7b', VOICE_LLM_PROVIDER_DEFAULTS.openai.model, VOICE_LLM_KNOWN_MODELS),
    'custom-model:7b',
  );
});


test('dictionary helpers trim, deduplicate case-insensitively and serialize by newline', () => {
  assert.deepEqual(parseDictionaryWords('  Vuesp \nGigaEdge\nvuesp\nusp ; GigaEdge, # comment\n'), [
    'Vuesp',
    'GigaEdge',
    'usp',
  ]);
  assert.deepEqual(parseDictionaryWords(''), []);
  assert.deepEqual(parseDictionaryWords('\n  \n# only comments\n'), []);
  assert.equal(serializeDictionaryWords([' Vuesp ', 'GigaEdge', 'vuesp', '']), 'Vuesp\nGigaEdge');
  assert.equal(serializeDictionaryWords([]), '');
});

test('ASR language support and options cover auto/ru/en and Whisper/OpenAI', () => {
  assert.equal(supportsAsrLanguage('openai', 'whisper-1'), true);
  assert.equal(supportsAsrLanguage('sherpa', 'sherpa-onnx-whisper-tiny'), true);
  assert.equal(supportsAsrLanguage('sherpa', 'Sherpa-ONNX-Whisper-Tiny'), true);
  assert.equal(supportsAsrLanguage('sherpa', 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16'), false);
  assert.equal(supportsAsrLanguage('sherpa', 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28'), false);
  assert.equal(supportsAsrLanguage('sherpa', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'), false);
  assert.equal(supportsAsrLanguage('sherpa', 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8'), false);

  const labels: Record<string, string> = {
    'voice.pages.asr.languages.auto': 'Авто',
    'voice.pages.asr.languages.ru': 'Русский',
    'voice.pages.asr.languages.en': 'English',
  };
  const translate = (key: string): string => labels[key] ?? key;
  assert.deepEqual(voiceAsrLanguageOptions(translate), [
    { name: 'Авто', value: 'auto' },
    { name: 'Русский', value: 'ru' },
    { name: 'English', value: 'en' },
  ]);
  assert.deepEqual(voiceAsrLanguageOptions(translate, 'de'), [
    { name: 'Авто', value: 'auto' },
    { name: 'Русский', value: 'ru' },
    { name: 'English', value: 'en' },
    { name: 'de', value: 'de' },
  ]);
  assert.equal(voiceAsrLanguageOptions(translate, 'en').length, 3);
});

test('ASR language options for local catalog models follow catalog languages', () => {
  const labels: Record<string, string> = {
    'voice.pages.asr.languages.auto': 'Авто',
    'voice.pages.asr.languages.ru': 'Русский',
    'voice.pages.asr.languages.en': 'English',
    'voice.pages.asr.languages.bg': 'Болгарский',
    'voice.pages.asr.languages.de': 'Немецкий',
  };
  const translate = (key: string): string => labels[key] ?? key;
  const findEntry = (modelId: string) =>
    VOICE_MODEL_CATALOG.find(entry => entry.kind === 'asr' && entry.modelId === modelId);
  const zipformer = findEntry('sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16');
  const gigaam = findEntry('sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28');
  const parakeet = findEntry('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8');
  const whisper = findEntry('sherpa-onnx-whisper-tiny');
  assert.ok(zipformer && gigaam && parakeet && whisper);
  assert.deepEqual(zipformer.languages, ['ru']);
  assert.deepEqual(gigaam.languages, ['ru', 'en']);
  assert.equal(parakeet.languages.length, 25);
  assert.deepEqual(whisper.languages, ['ru', 'en']);

  assert.deepEqual(voiceAsrLanguageOptionsForModel(zipformer.languages, translate, 'ru'), [
    { name: 'Русский', value: 'ru' },
  ]);
  assert.deepEqual(voiceAsrLanguageOptionsForModel(gigaam.languages, translate, 'en'), [
    { name: 'Русский', value: 'ru' },
    { name: 'English', value: 'en' },
  ]);
  assert.deepEqual(voiceAsrLanguageOptionsForModel(whisper.languages, translate, 'auto', { allowAuto: true }), [
    { name: 'Авто', value: 'auto' },
    { name: 'Русский', value: 'ru' },
    { name: 'English', value: 'en' },
  ]);
  const parakeetOptions = voiceAsrLanguageOptionsForModel(
    parakeet.languages,
    translate,
    'ru',
    { allowAuto: true },
  );
  assert.equal(parakeetOptions.length, 26);
  assert.equal(parakeetOptions[0]?.value, 'auto');
  assert.equal(parakeetOptions.some(option => option.value === 'ru'), true);
  assert.equal(parakeetOptions.some(option => option.value === 'uk'), true);
  assert.deepEqual(voiceAsrLanguageOptionsForModel(['ru'], translate, 'ru', { allowAuto: false }), [
    { name: 'Русский', value: 'ru' },
  ]);
  assert.deepEqual(voiceAsrLanguageOptionsForModel(['ru', 'en'], translate, 'xx', { allowAuto: false }), [
    { name: 'Русский', value: 'ru' },
    { name: 'English', value: 'en' },
    { name: 'xx', value: 'xx' },
  ]);
});


test('ASR i18n keys match between ru/en and compile without message errors', () => {
  const flatten = (value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> => {
    if (typeof value === 'string') {
      out[prefix] = value;
      return out;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [key, nested] of Object.entries(value)) {
        flatten(nested, prefix ? `${prefix}.${key}` : key, out);
      }
    }
    return out;
  };
  const ruAsr = flatten(ru.voice.pages.asr);
  const enAsr = flatten(en.voice.pages.asr);
  assert.deepEqual(Object.keys(ruAsr).sort(), Object.keys(enAsr).sort());
  assert.equal(ru.voice.pages.asr.modelLabels.parakeetTdtV3, 'Parakeet TDT 0.6B v3 (25 языков)');
  assert.equal(en.voice.pages.asr.modelLabels.parakeetTdtV3, 'Parakeet TDT 0.6B v3 (25 languages)');
  assert.equal(ru.voice.pages.asr.modelLabels.parakeetUltra, 'Parakeet Ultra (25 языков)');
  assert.equal(en.voice.pages.asr.modelLabels.parakeetUltra, 'Parakeet Ultra (25 languages)');
  for (const [key, message] of [...Object.entries(ruAsr), ...Object.entries(enAsr)]) {
    const errors: string[] = [];
    baseCompile(message, { onError: error => { errors.push(`${error.message}`); } });
    assert.deepEqual(errors, [], `voice.pages.asr.${key} must compile: ${message}`);
  }
});


test('checkVoiceSaveAvailability blocks local and network configurations until valid', () => {
  const base = {
    model: '',
    isLocalModelInstalled: false,
    isConnectionReady: false,
    connectionState: 'idle' as const,
    availableModels: [] as readonly string[],
  };
  assert.deepEqual(
    checkVoiceSaveAvailability({ ...base, isLocal: true, model: 'model-a', isLocalModelInstalled: false }),
    { canSave: false, reason: 'localModel' },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({ ...base, isLocal: true, model: '', isLocalModelInstalled: true }),
    { canSave: false, reason: 'localModel' },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({ ...base, isLocal: true, model: 'model-a', isLocalModelInstalled: true }),
    { canSave: true, reason: null },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({ ...base, isLocal: false, model: 'model-a' }),
    { canSave: false, reason: 'connectionNotReady' },
  );
  for (const connectionState of ['idle', 'loading', 'error'] as const) {
    assert.deepEqual(
      checkVoiceSaveAvailability({
        ...base,
        isLocal: false,
        model: 'model-a',
        isConnectionReady: true,
        connectionState,
        availableModels: ['model-a'],
      }),
      { canSave: false, reason: 'connectionNotChecked' },
    );
  }
  assert.deepEqual(
    checkVoiceSaveAvailability({
      ...base,
      isLocal: false,
      model: 'model-b',
      isConnectionReady: true,
      connectionState: 'ok',
      availableModels: ['model-a'],
    }),
    { canSave: false, reason: 'serverModel' },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({
      ...base,
      isLocal: false,
      model: 'model-a',
      isConnectionReady: true,
      connectionState: 'ok',
      availableModels: ['model-a'],
    }),
    { canSave: true, reason: null },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({
      ...base,
      isLocal: false,
      model: 'model-a',
      isConnectionReady: true,
      connectionState: 'ok',
      availableModels: ['model-a'],
      voice: '',
      availableVoices: ['alloy'],
    }),
    { canSave: false, reason: 'voice' },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({
      ...base,
      isLocal: true,
      model: 'model-a',
      isLocalModelInstalled: true,
      voice: 'unknown',
      availableVoices: ['dmitri'],
    }),
    { canSave: false, reason: 'voice' },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({
      ...base,
      isLocal: true,
      model: 'model-a',
      isLocalModelInstalled: true,
      voice: 'dmitri',
      availableVoices: ['dmitri'],
    }),
    { canSave: true, reason: null },
  );
  assert.deepEqual(
    checkVoiceSaveAvailability({
      ...base,
      isLocal: false,
      model: 'model-a',
      isConnectionReady: true,
      connectionState: 'ok',
      availableModels: ['model-a'],
      voice: 'alloy',
      availableVoices: ['alloy'],
      isDirty: false,
    }),
    { canSave: false, reason: 'noChanges' },
  );
});

test('resolveVoiceConnectionStatus maps readiness and load state to UI status', () => {
  assert.equal(resolveVoiceConnectionStatus(false, 'ok'), 'configure');
  assert.equal(resolveVoiceConnectionStatus(true, 'loading'), 'checking');
  assert.equal(resolveVoiceConnectionStatus(true, 'ok'), 'ok');
  assert.equal(resolveVoiceConnectionStatus(true, 'error'), 'error');
  assert.equal(resolveVoiceConnectionStatus(true, 'idle'), 'idle');
});

test('voice components and settings i18n keys match between ru/en and compile', () => {
  const flatten = (value: unknown, prefix = '', out: Record<string, string> = {}): Record<string, string> => {
    if (typeof value === 'string') {
      out[prefix] = value;
      return out;
    }
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      for (const [key, nested] of Object.entries(value)) {
        flatten(nested, prefix ? `${prefix}.${key}` : key, out);
      }
    }
    return out;
  };
  const ruPiper = flatten(ru.voice.components.piper);
  const enPiper = flatten(en.voice.components.piper);
  assert.deepEqual(Object.keys(ruPiper).sort(), Object.keys(enPiper).sort());
  const ruTts = flatten(ru.voice.pages.tts);
  const enTts = flatten(en.voice.pages.tts);
  assert.deepEqual(Object.keys(ruTts).sort(), Object.keys(enTts).sort());
  assert.equal(ru.voice.settings.localAsrHint.includes('8765'), false);
  assert.equal(ru.voice.settings.localTtsHint.includes('8765'), false);
  assert.equal(en.voice.settings.localAsrHint.includes('8765'), false);
  assert.equal(en.voice.settings.localTtsHint.includes('8765'), false);
  const ruSettings = flatten(ru.voice.settings);
  const enSettings = flatten(en.voice.settings);
  assert.deepEqual(Object.keys(ruSettings).sort(), Object.keys(enSettings).sort());
  for (const [key, message] of [
    ...Object.entries(ruPiper),
    ...Object.entries(enPiper),
    ...Object.entries(ruTts),
    ...Object.entries(enTts),
    ...Object.entries(ruSettings),
    ...Object.entries(enSettings),
  ]) {
    const errors: string[] = [];
    baseCompile(message, { onError: error => { errors.push(`${error.message}`); } });
    assert.deepEqual(errors, [], `voice key ${key} must compile: ${message}`);
  }
});
