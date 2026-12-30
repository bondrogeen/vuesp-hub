import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCompile } from '@intlify/message-compiler';

import ru from '@/i18n/locales/ru.ts';
import en from '@/i18n/locales/en.ts';
import { insertVoiceTranscript } from '@/utils/voiceTranscript.ts';
import { VOICE_ICON_EXTRAS } from '@/utils/voiceIconExtras.ts';

test('insertVoiceTranscript appends with a separating space without overwriting existing text', () => {
  assert.deepEqual(insertVoiceTranscript('', 'привет'), { value: 'привет', caretPosition: 6 });
  assert.deepEqual(insertVoiceTranscript('Привет', 'мир'), {
    value: 'Привет мир',
    caretPosition: 10,
  });
  assert.deepEqual(insertVoiceTranscript('Привет ', 'мир'), {
    value: 'Привет мир',
    caretPosition: 10,
  });
});

test('insertVoiceTranscript inserts at the cursor and replaces a selection', () => {
  assert.deepEqual(insertVoiceTranscript('Привет мир', 'большой', 7, 7), {
    value: 'Привет большой мир',
    caretPosition: 15,
  });
  assert.deepEqual(insertVoiceTranscript('Привет мир', 'друг', 7, 10), {
    value: 'Привет друг',
    caretPosition: 11,
  });
  assert.deepEqual(insertVoiceTranscript('Привет', 'мир', 100, 100), {
    value: 'Привет мир',
    caretPosition: 10,
  });
  assert.deepEqual(insertVoiceTranscript('Привет', '   '), {
    value: 'Привет',
    caretPosition: 6,
  });
});

test('LLM chat microphone i18n keys exist in both locales and compile', () => {
  const keys = ['chatMicTitle', 'chatMicReleaseTitle', 'chatMicRecording', 'chatMicRecognizing'] as const;
  for (const key of keys) {
    const ruMessage = ru.voice.pages.llm[key];
    const enMessage = en.voice.pages.llm[key];
    assert.equal(typeof ruMessage, 'string', `ru.voice.pages.llm.${key}`);
    assert.equal(typeof enMessage, 'string', `en.voice.pages.llm.${key}`);
    for (const message of [ruMessage, enMessage]) {
      const errors: string[] = [];
      baseCompile(message, { onError: error => { errors.push(`${error.message}`); } });
      assert.deepEqual(errors, [], `voice.pages.llm.${key} must compile: ${message}`);
    }
  }
});

test('microphone icon fallback is available for the LLM chat button', () => {
  const icon = VOICE_ICON_EXTRAS.microphone;
  assert.ok(icon);
  assert.equal(icon.viewBox, '0 0 24 24');
  assert.equal(icon.mode, 'stroke');
  assert.ok(icon.body.includes('M12 2a3 3 0 0 0-3 3v7'));
});
