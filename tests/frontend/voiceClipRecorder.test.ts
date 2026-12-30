import assert from 'node:assert/strict';
import { test } from 'node:test';

import { baseCompile } from '@intlify/message-compiler';

import { useVoiceClipRecorder } from '@/composables/useVoiceClipRecorder.ts';
import ru from '@/i18n/locales/ru.ts';
import en from '@/i18n/locales/en.ts';

test('clip recorder reports an empty recording when released before microphone is ready', async () => {
  const originalSecureContext = Object.getOwnPropertyDescriptor(globalThis, 'isSecureContext');
  const originalAudioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

  class MockAudioContext {
    sampleRate = 16_000;
    state = 'running';

    async resume(): Promise<void> {}

    async close(): Promise<void> {}
  }

  Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
  Object.defineProperty(globalThis, 'AudioContext', { value: MockAudioContext, configurable: true });
  Object.defineProperty(navigator, 'mediaDevices', {
    value: {
      getUserMedia: async () => ({ getTracks: () => [] }),
    },
    configurable: true,
  });

  try {
    const errors: string[] = [];
    let recorded = 0;
    const recorder = useVoiceClipRecorder({
      onRecorded: () => {
        recorded += 1;
      },
      onError: key => errors.push(key),
    });
    recorder.onPressStart();
    recorder.onPressEnd();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(errors, ['voice.pages.asr.recordEmpty']);
    assert.equal(recorded, 0);
    assert.equal(recorder.isRecording.value, false);
    recorder.dispose();
  } finally {
    if (originalSecureContext) Object.defineProperty(globalThis, 'isSecureContext', originalSecureContext);
    else delete (globalThis as { isSecureContext?: unknown }).isSecureContext;
    if (originalAudioContext) Object.defineProperty(globalThis, 'AudioContext', originalAudioContext);
    else delete (globalThis as { AudioContext?: unknown }).AudioContext;
    if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    else delete (navigator as { mediaDevices?: unknown }).mediaDevices;
  }
});

test('assistant microphone i18n keys exist in both locales and compile', () => {
  const keys = ['inputLabel', 'micTitle', 'micReleaseTitle', 'micRecording', 'micRecognizing'] as const;
  for (const key of keys) {
    const ruMessage = ru.voice[key];
    const enMessage = en.voice[key];
    assert.equal(typeof ruMessage, 'string', `ru.voice.${key}`);
    assert.equal(typeof enMessage, 'string', `en.voice.${key}`);
    for (const message of [ruMessage, enMessage]) {
      const errors: string[] = [];
      baseCompile(message, { onError: error => { errors.push(`${error.message}`); } });
      assert.deepEqual(errors, [], `voice.${key} must compile: ${message}`);
    }
  }
});
