import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCompile } from '@intlify/message-compiler';

import ru from '@/i18n/locales/ru.ts';
import en from '@/i18n/locales/en.ts';
import { DEFAULT_VOICE_SETTINGS } from '@root/shared/voiceSettings.ts';
import type { IVoiceCapabilities } from '@root/shared/voiceProtocol.ts';
import type { IVoiceTtsOverrideForm } from '@/types/voiceDevices.ts';
import {
  VOICE_DEVICE_ERROR_KEYS,
  VOICE_ENDPOINT_KIND_FILTERS,
  applyVoiceTtsProviderDefaults,
  buildProfileTtsForm,
  editorProfileApiKey,
  editorProfileApiKeyCleared,
  endpointCapabilityBadges,
  filterEndpointsByKind,
  formatEndpointCapabilities,
  formatProfileOverridesSummary,
  formatVoiceDeviceTimestamp,
  profileOverrideBadges,
  profileOverrideSections,
  shouldShowTtsApiKey,
  voiceDeviceErrorMessage,
  voiceDeviceErrorKey,
  voiceEndpointKindFilterOptions,
  voiceEndpointKindLabel,
  voiceTtsModelOptions,
  voiceTtsProviderDefaults,
  voiceTtsVoiceOptions,
} from '@/utils/voiceDevices.ts';
const flatMessages: Record<string, string> = {
  'voice.pages.devices.summary.inheritAll': 'Наследует настройки по умолчанию',
  'voice.pages.devices.summary.inheritTts': 'TTS наследуется по умолчанию',
  'voice.pages.devices.summary.tts': 'TTS: {details}',
  'voice.pages.devices.summary.output': 'вывод: {output}',
  'voice.pages.devices.outputs.hub': 'хаб',
  'voice.pages.devices.outputs.client': 'устройство',
  'voice.pages.devices.outputs.none': 'без озвучки',
  'voice.pages.devices.summary.sections.asr': 'ASR',
  'voice.pages.devices.summary.sections.tts': 'TTS',
  'voice.pages.devices.summary.sections.llm': 'LLM',
  'voice.pages.devices.summary.sections.vad': 'VAD',
  'voice.pages.devices.summary.sections.historyTurns': 'История',
  'voice.pages.devices.bulk.allKinds': 'Все устройства',
  'voice.pages.devices.kinds.esp32': 'ESP32',
  'voice.pages.devices.kinds.android': 'Android',
  'voice.pages.devices.kinds.usb': 'USB',
  'voice.pages.devices.kinds.web': 'Web',
  'voice.pages.devices.kinds.custom': 'Другое',
  'voice.pages.devices.endpoint.capabilities': 'PCM-вывод: {rates} Гц',
  'voice.pages.devices.endpoint.badges.localTts': 'Локальный TTS',
  'voice.pages.devices.endpoint.badges.wakeWord': 'Wake word',
  'voice.pages.devices.endpoint.badges.display': 'Экран',
  'voice.pages.devices.editor.voiceOption': '{voice} — {gender}',
  'voice.pages.devices.editor.voiceGenders.male': 'мужской',
  'voice.pages.devices.editor.voiceGenders.female': 'женский',
  'voice.pages.devices.errors.PROFILE_IN_USE': 'Профиль используется',
  'voice.pages.devices.errors.ENDPOINT_ACTIVE': 'Устройство активно',
  'voice.pages.devices.errors.INVALID_PROFILE': 'Плохой профиль',
  'voice.pages.devices.errors.INVALID_ENDPOINT': 'Плохое устройство',
  'voice.pages.devices.errors.INVALID_ASSIGN': 'Плохое назначение',
  'voice.pages.devices.errors.PROFILE_NOT_FOUND': 'Профиль не найден',
  'voice.pages.devices.errors.ENDPOINT_NOT_FOUND': 'Устройство не найдено',
};

const translate = (key: string, params?: Record<string, unknown>): string =>
  (flatMessages[key] ?? key).replace(/\{(\w+)\}/g, (_match, name: string) => String(params?.[name] ?? ''));

test('devices i18n keys match between ru/en and compile without message errors', () => {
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
  const ruDevices = flatten(ru.voice.pages.devices);
  const enDevices = flatten(en.voice.pages.devices);
  assert.deepEqual(Object.keys(ruDevices).sort(), Object.keys(enDevices).sort());
  assert.equal(ru.voice.nav.devices, 'Устройства');
  assert.equal(en.voice.nav.devices, 'Devices');
  assert.deepEqual(Object.keys(ru.voice.nav).sort(), Object.keys(en.voice.nav).sort());
  for (const [key, message] of [...Object.entries(ruDevices), ...Object.entries(enDevices)]) {
    assert.ok(!/\{\s*\}/.test(message), `voice.pages.devices.${key} must not contain raw {}: ${message}`);
    const errors: string[] = [];
    baseCompile(message, { onError: error => { errors.push(`${error.message}`); } });
    assert.deepEqual(errors, [], `voice.pages.devices.${key} must compile: ${message}`);
  }
});

test('filterEndpointsByKind filters endpoints by kind and keeps all on all', () => {
  const endpoints = [
    { id: 'esp32:a', deviceKind: 'esp32' as const },
    { id: 'android:b', deviceKind: 'android' as const },
    { id: 'esp32:c', deviceKind: 'esp32' as const },
  ];
  const all = filterEndpointsByKind(endpoints, 'all');
  assert.deepEqual(all.map(item => item.id), ['esp32:a', 'android:b', 'esp32:c']);
  assert.notEqual(all, endpoints);
  assert.deepEqual(filterEndpointsByKind(endpoints, 'esp32').map(item => item.id), ['esp32:a', 'esp32:c']);
  assert.deepEqual(filterEndpointsByKind(endpoints, 'web'), []);
  assert.deepEqual(VOICE_ENDPOINT_KIND_FILTERS, ['all', 'esp32', 'android', 'usb', 'web', 'custom']);
  const options = voiceEndpointKindFilterOptions(translate);
  assert.deepEqual(options.map(item => item.value), [...VOICE_ENDPOINT_KIND_FILTERS]);
  assert.equal(options[0]?.name, 'Все устройства');
  assert.equal(voiceEndpointKindLabel('custom', translate), 'Другое');
});

test('profile override summary and badges reflect overridden sections', () => {
  assert.equal(formatProfileOverridesSummary({}, translate), 'Наследует настройки по умолчанию');
  assert.equal(formatProfileOverridesSummary(undefined, translate), 'Наследует настройки по умолчанию');
  assert.equal(formatProfileOverridesSummary({ vad: { silenceMs: 500 } }, translate), 'TTS наследуется по умолчанию');
  assert.equal(
    formatProfileOverridesSummary({
      tts: { provider: 'gigaedge', voice: 'ru-giga-f01', sampleRate: 24_000, output: 'hub' },
    }, translate),
    'TTS: gigaedge / ru-giga-f01 · 24000 · вывод: хаб',
  );
  assert.deepEqual(profileOverrideSections({
    asr: { model: 'a' },
    tts: { output: 'client' },
    llm: { model: 'l' },
    vad: { threshold: 150 },
    historyTurns: 3,
  }), ['asr', 'tts', 'llm', 'vad', 'historyTurns']);
  assert.deepEqual(profileOverrideBadges({
    asr: { model: 'a' },
    tts: { output: 'client' },
    llm: { model: 'l' },
    vad: { threshold: 150 },
    historyTurns: 3,
  }, translate), ['ASR', 'TTS', 'LLM', 'VAD', 'История']);
  assert.deepEqual(profileOverrideBadges({}, translate), []);
});

const capabilities = (overrides: Partial<IVoiceCapabilities> = {}): IVoiceCapabilities => ({
  audio: {
    input: { format: 'pcm16', sampleRate: 16_000 },
    output: { format: 'pcm16', sampleRates: [8_000, 16_000] },
  },
  tts: { local: true },
  wakeWord: { local: true, phrases: ['Эй Вуэсп'] },
  display: { text: true },
  ...overrides,
});

test('endpoint capabilities summary and badges include PCM, local TTS, wake word and display', () => {
  const caps = capabilities();
  assert.equal(formatEndpointCapabilities(caps, translate), 'PCM-вывод: 8000, 16000 Гц');
  assert.deepEqual(endpointCapabilityBadges(caps, translate), ['Локальный TTS', 'Wake word', 'Экран']);
  const minimal = capabilities({
    tts: { local: false },
    wakeWord: undefined,
    display: undefined,
  });
  assert.deepEqual(endpointCapabilityBadges(minimal, translate), []);
  assert.equal(
    formatEndpointCapabilities({
      ...minimal,
      audio: { ...minimal.audio, output: { format: 'pcm16', sampleRates: [] } },
    }, translate),
    '',
  );
});

test('TTS profile form helpers apply provider defaults and options', () => {
  assert.equal(voiceTtsProviderDefaults('gigaedge').model, 'gigaedge-ru');
  assert.equal(voiceTtsProviderDefaults('gigaedge').url, '');
  assert.equal(voiceTtsProviderDefaults('sherpa').url, '');
  assert.equal(voiceTtsProviderDefaults('openai').url, 'https://api.openai.com/v1');
  const base: IVoiceTtsOverrideForm = {
    provider: 'sherpa',
    url: '',
    model: 'vits-piper-ru_RU-dmitri-medium',
    voice: 'dmitri',
    sampleRate: 22_050,
    output: 'client',
    apiKey: '',
    clearApiKey: false,
  };
  const openai = applyVoiceTtsProviderDefaults(base, 'openai');
  assert.equal(openai.provider, 'openai');
  assert.equal(openai.url, 'https://api.openai.com/v1');
  assert.equal(openai.model, '');
  assert.equal(openai.voice, 'alloy');
  assert.equal(openai.sampleRate, 24_000);
  assert.equal(openai.output, 'client');
  const customUrl = applyVoiceTtsProviderDefaults({ ...base, url: 'http://192.168.1.20:8765' }, 'openai');
  assert.equal(customUrl.url, 'http://192.168.1.20:8765');
  const backToLocal = applyVoiceTtsProviderDefaults({ ...base, url: 'https://api.openai.com/v1' }, 'sherpa');
  assert.equal(backToLocal.url, '');
  assert.equal(backToLocal.model, 'vits-piper-ru_RU-dmitri-medium');
  const giga = applyVoiceTtsProviderDefaults({ ...base, url: 'http://192.168.1.20:8765' }, 'gigaedge');
  assert.equal(giga.url, '');
  assert.equal(giga.model, 'gigaedge-ru');
  assert.equal(giga.voice, 'ru-giga-f01');
  assert.equal(giga.sampleRate, 24_000);

  assert.deepEqual(
    voiceTtsVoiceOptions('sherpa', 'custom-voice', translate).map(item => item.value),
    ['dmitri', 'irina', 'denis', 'ruslan', 'custom-voice'],
  );
  assert.equal(voiceTtsVoiceOptions('gigaedge', 'ru-giga-f01', translate)[0]?.name, 'ru-giga-f01 — женский');
  assert.deepEqual(
    voiceTtsModelOptions('gigaedge', 'custom-model').map(item => item.value),
    ['gigaedge-ru', 'custom-model'],
  );

  const form = buildProfileTtsForm({
    tts: { provider: 'gigaedge', voice: 'ru-giga-m01', output: 'none' },
  }, DEFAULT_VOICE_SETTINGS.tts);
  assert.equal(form.provider, 'gigaedge');
  assert.equal(form.model, DEFAULT_VOICE_SETTINGS.tts.model);
  assert.equal(form.voice, 'ru-giga-m01');
  assert.equal(form.sampleRate, DEFAULT_VOICE_SETTINGS.tts.sampleRate);
  assert.equal(form.output, 'none');
  assert.equal(form.apiKey, '');
  assert.equal(form.clearApiKey, false);
  assert.equal(editorProfileApiKey({ tts: { apiKey: 'secret' } }), 'secret');
  assert.equal(editorProfileApiKey({ tts: { apiKey: null as unknown as string } }), '');
  assert.equal(editorProfileApiKeyCleared({ tts: { apiKey: null as unknown as string } }), true);
  assert.equal(editorProfileApiKeyCleared({ tts: { apiKey: 'secret' } }), false);
  assert.equal(editorProfileApiKeyCleared({}), false);
  assert.equal(shouldShowTtsApiKey('openai', 'https://api.openai.com/v1'), true);
  assert.equal(shouldShowTtsApiKey('openai', 'http://127.0.0.1:8080/v1'), false);
  assert.equal(shouldShowTtsApiKey('sherpa', 'https://api.openai.com/v1'), false);
});

test('voice device error helper maps known codes and falls back to message', () => {
  assert.equal(voiceDeviceErrorKey('PROFILE_IN_USE'), 'voice.pages.devices.errors.PROFILE_IN_USE');
  assert.equal(voiceDeviceErrorKey('UNKNOWN'), undefined);
  for (const code of Object.keys(VOICE_DEVICE_ERROR_KEYS)) {
    assert.equal(voiceDeviceErrorMessage({ code, message: 'raw' }, translate, 'fallback'), translate(VOICE_DEVICE_ERROR_KEYS[code]!));
  }
  assert.equal(
    voiceDeviceErrorMessage({ code: 'ENDPOINT_ACTIVE', message: 'endpoint is active' }, translate, 'fallback'),
    'Устройство активно',
  );
  assert.equal(voiceDeviceErrorMessage({ code: 'UNKNOWN', message: 'plain error' }, translate, 'fallback'), 'plain error');
  assert.equal(voiceDeviceErrorMessage({ message: '  spaced  ' }, translate, 'fallback'), 'spaced');
  assert.equal(voiceDeviceErrorMessage(new Error('boom'), translate, 'fallback'), 'boom');
  assert.equal(voiceDeviceErrorMessage(null, translate, 'fallback'), 'fallback');
  assert.equal(voiceDeviceErrorMessage({}, translate, 'fallback'), 'fallback');
});

test('voice device timestamp formatter handles valid and invalid values', () => {
  assert.equal(formatVoiceDeviceTimestamp('not-a-date', 'ru-RU'), '');
  const formatted = formatVoiceDeviceTimestamp('2026-01-02T03:04:05.000Z', 'ru-RU');
  assert.ok(formatted.length > 0);
  assert.ok(formatted.includes('2026'));
});
