import assert from 'node:assert/strict';
import { test } from 'node:test';
import { baseCompile } from '@intlify/message-compiler';

import ru from '@/i18n/locales/ru.ts';
import en from '@/i18n/locales/en.ts';
import type { IVoiceTraceEvent } from '@root/shared/voiceTrace.ts';
import {
  VOICE_TRACE_STAGE_CLASSES,
  formatVoiceTraceBytes,
  formatVoiceTraceDuration,
  formatVoiceTraceTime,
  groupVoiceTraceEvents,
  prettyVoiceTraceData,
} from '@/utils/voiceTrace.ts';

const makeEvent = (partial: Partial<IVoiceTraceEvent> & Pick<IVoiceTraceEvent, 'id' | 'stage' | 'event'>): IVoiceTraceEvent => ({
  at: 1_700_000_000_000 + partial.id,
  sessionId: 'session-1',
  endpointId: 'web:one',
  endpointName: 'Web One',
  model: 'vuesp-hub-web',
  ...partial,
});

test('voice trace formatters handle time, duration and bytes', () => {
  const timestamp = new Date(2024, 0, 2, 3, 4, 5, 6).getTime();
  assert.equal(formatVoiceTraceTime(timestamp), '03:04:05.006');
  assert.equal(formatVoiceTraceDuration(undefined), '');
  assert.equal(formatVoiceTraceDuration(12.6), '13 ms');
  assert.equal(formatVoiceTraceDuration(1_500), '1.50 s');
  assert.equal(formatVoiceTraceBytes(undefined), '');
  assert.equal(formatVoiceTraceBytes(512), '512 B');
  assert.equal(formatVoiceTraceBytes(2_048), '2.0 KB');
  assert.equal(formatVoiceTraceBytes(2 * 1_024 * 1_024), '2.00 MB');
  assert.equal(prettyVoiceTraceData({ a: 1 }), '{\n  "a": 1\n}');
  assert.deepEqual(Object.keys(VOICE_TRACE_STAGE_CLASSES).sort(), [
    'asr', 'error', 'input', 'llm', 'output', 'session', 'system', 'tool', 'tts', 'vad',
  ]);
});

test('groupVoiceTraceEvents groups events by session and turn', () => {
  const events = [
    makeEvent({ id: 1, stage: 'session', event: 'hello', data: { profileId: 'kitchen', profileName: 'Kitchen' } }),
    makeEvent({ id: 2, stage: 'session', event: 'ready' }),
    makeEvent({ id: 3, stage: 'input', event: 'text', turnId: 't_1', text: 'Привет' }),
    makeEvent({ id: 4, stage: 'output', event: 'answer', turnId: 't_1', text: 'Ответ' }),
    makeEvent({ id: 5, sessionId: 'session-2', endpointId: 'esp32:two', stage: 'input', event: 'activate' }),
    makeEvent({ id: 6, stage: 'session', event: 'close', durationMs: 100 }),
  ];
  const groups = groupVoiceTraceEvents(events);
  assert.equal(groups.length, 2);
  const first = groups[0]!;
  assert.equal(first.sessionId, 'session-1');
  assert.equal(first.profileId, 'kitchen');
  assert.equal(first.profileName, 'Kitchen');
  assert.deepEqual(first.turns.map(turn => turn.key), ['__session', 't_1', '__close']);
  assert.deepEqual(first.turns[1]?.events.map(event => event.id), [3, 4]);
  assert.equal(groups[1]?.sessionId, 'session-2');
  assert.equal(groups[1]?.endpointId, 'esp32:two');
});

test('debug i18n keys match between ru/en and compile', () => {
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
  const ruDebug = flatten(ru.voice.pages.debug);
  const enDebug = flatten(en.voice.pages.debug);
  assert.deepEqual(Object.keys(ruDebug).sort(), Object.keys(enDebug).sort());
  assert.ok(ru.voice.nav.debug);
  assert.ok(en.voice.nav.debug);
  assert.deepEqual(Object.keys(ru.voice.nav).sort(), Object.keys(en.voice.nav).sort());
  for (const [key, message] of [...Object.entries(ruDebug), ...Object.entries(enDebug)]) {
    assert.ok(!/\{\s*\}/.test(message), `voice.pages.debug.${key} must not contain raw {}: ${message}`);
    const errors: string[] = [];
    baseCompile(message, { onError: error => { errors.push(`${error.message}`); } });
    assert.deepEqual(errors, [], `voice.pages.debug.${key} must compile: ${message}`);
  }
});
