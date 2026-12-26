import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCompile } from '@intlify/message-compiler';

import ru from '@/i18n/locales/ru.ts';
import en from '@/i18n/locales/en.ts';

import { DEFAULT_VOICE_SETTINGS, VOICE_PROVIDER_CATALOG } from '@root/shared/voiceSettings.ts';
import {
  VOICE_ASR_KNOWN_URLS,
  VOICE_ASR_PROVIDER_DEFAULTS,
  VOICE_LLM_KNOWN_MODELS,
  VOICE_LLM_KNOWN_URLS,
  VOICE_LLM_PROVIDER_DEFAULTS,
  VOICE_TTS_KNOWN_URLS,
  VOICE_TTS_PROVIDER_DEFAULTS,
  buildVoiceSettingsPayload,
  isLocalProviderUrl,
  parseDictionaryWords,
  resolveProviderModel,
  resolveProviderUrl,
  serializeDictionaryWords,
  supportsAsrLanguage,
  voiceAsrLanguageOptions,
} from '@/utils/voiceSettings.ts';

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

test('TTS provider defaults and URL replacement keep custom URLs', () => {
  assert.deepEqual(VOICE_TTS_PROVIDER_DEFAULTS.sherpa, {
    url: 'http://127.0.0.1:8765',
    model: 'vits-piper-ru_RU-dmitri-medium',
    voice: 'dmitri',
    sampleRate: 22_050,
  });
  assert.deepEqual(VOICE_TTS_PROVIDER_DEFAULTS.gigaedge, {
    url: 'http://127.0.0.1:8765',
    model: 'gigaedge-ru',
    voice: 'ru-giga-f01',
    sampleRate: 24_000,
  });
  assert.equal(VOICE_TTS_PROVIDER_DEFAULTS.openai.url, 'https://api.openai.com/v1');
  assert.equal(VOICE_TTS_PROVIDER_DEFAULTS.openai.model, 'tts-1');
  assert.equal(VOICE_TTS_PROVIDER_DEFAULTS.openai.voice, 'alloy');

  assert.equal(
    resolveProviderUrl('http://127.0.0.1:8765', VOICE_TTS_PROVIDER_DEFAULTS.openai.url, VOICE_TTS_KNOWN_URLS),
    'https://api.openai.com/v1',
  );
  assert.equal(
    resolveProviderUrl('http://127.0.0.1:8765/', VOICE_TTS_PROVIDER_DEFAULTS.gigaedge.url, VOICE_TTS_KNOWN_URLS),
    'http://127.0.0.1:8765',
  );
  assert.equal(
    resolveProviderUrl('', VOICE_TTS_PROVIDER_DEFAULTS.sherpa.url, VOICE_TTS_KNOWN_URLS),
    'http://127.0.0.1:8765',
  );
  assert.equal(
    resolveProviderUrl('http://192.168.1.20:8765', VOICE_TTS_PROVIDER_DEFAULTS.openai.url, VOICE_TTS_KNOWN_URLS),
    'http://192.168.1.20:8765',
  );
});

test('ASR provider defaults and URL replacement keep custom URLs', () => {
  assert.deepEqual(VOICE_ASR_PROVIDER_DEFAULTS.sherpa, {
    url: 'http://127.0.0.1:8765',
    model: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
    language: 'ru',
  });
  assert.deepEqual(VOICE_ASR_PROVIDER_DEFAULTS.openai, {
    url: 'https://api.openai.com/v1',
    model: 'whisper-1',
    language: 'ru',
  });
  assert.equal(
    resolveProviderUrl('http://127.0.0.1:8765', VOICE_ASR_PROVIDER_DEFAULTS.openai.url, VOICE_ASR_KNOWN_URLS),
    'https://api.openai.com/v1',
  );
  assert.equal(
    resolveProviderUrl('http://custom-asr:9000', VOICE_ASR_PROVIDER_DEFAULTS.sherpa.url, VOICE_ASR_KNOWN_URLS),
    'http://custom-asr:9000',
  );
});

test('LLM provider defaults recognize the local OpenAI-compatible Ollama URL', () => {
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, 'http://127.0.0.1:11434');
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.ollama.model, 'qwen2.5:7b-instruct');
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.openai.url, 'https://api.openai.com/v1');
  assert.equal(VOICE_LLM_PROVIDER_DEFAULTS.openai.model, 'gpt-4o-mini');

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
    resolveProviderUrl('https://llm.example.com/v1', VOICE_LLM_PROVIDER_DEFAULTS.ollama.url, VOICE_LLM_KNOWN_URLS),
    'https://llm.example.com/v1',
  );

  assert.equal(
    resolveProviderModel('gpt-4o-mini', VOICE_LLM_PROVIDER_DEFAULTS.ollama.model, VOICE_LLM_KNOWN_MODELS),
    'qwen2.5:7b-instruct',
  );
  assert.equal(
    resolveProviderModel('', VOICE_LLM_PROVIDER_DEFAULTS.openai.model, VOICE_LLM_KNOWN_MODELS),
    'gpt-4o-mini',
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
