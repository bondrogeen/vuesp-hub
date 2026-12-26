import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  applyVoiceDictionary,
  buildAsrPrompt,
  parseCustomWords,
  parseReplacements,
} from '@server/modules/voice/dictionary.ts';

test('parseCustomWords splits by lines, commas, semicolons and skips comments', () => {
  assert.deepEqual(
    parseCustomWords('vuesp, GigaEdge; Ollama\n# comment, ignored\nvuesp\n  Vuesp  ;\n Hub  '),
    ['vuesp', 'GigaEdge', 'Ollama', 'Hub'],
  );
  assert.deepEqual(parseCustomWords(''), []);
  assert.deepEqual(parseCustomWords('# only comment\n   '), []);
});

test('parseReplacements supports = and =>, priorities, comments and dedup', () => {
  assert.deepEqual(
    parseReplacements([
      'views pub = vuesp',
      'vsp => Vuesp',
      '# comment = ignored',
      'bad line',
      ' = no-from',
      'no-to = ',
      'X = first',
      'x = second',
    ].join('\n')),
    [
      { from: 'views pub', to: 'vuesp' },
      { from: 'vsp', to: 'Vuesp' },
      { from: 'X', to: 'first' },
    ],
  );
  assert.deepEqual(parseReplacements('a = b => c'), [{ from: 'a = b', to: 'c' }]);
});

test('applyVoiceDictionary applies explicit replacements case-insensitively with word boundaries', () => {
  const result = applyVoiceDictionary('Turn on usp now. USP! uspto xusp', {
    replacements: 'usp = Vuesp',
  });
  assert.equal(result, 'Turn on Vuesp now. Vuesp! uspto xusp');

  const phrase = applyVoiceDictionary('Open the views   pub, please.', {
    replacements: 'views pub => Vuesp',
  });
  assert.equal(phrase, 'Open the Vuesp, please.');

  const literal = applyVoiceDictionary('Open giga-edge now', {
    replacements: 'giga-edge = GigaEdge $1',
  });
  assert.equal(literal, 'Open GigaEdge $1 now');
});

test('applyVoiceDictionary fuzzy-corrects custom words including short variants', () => {
  assert.equal(
    applyVoiceDictionary('Turn on VSP now.', { customWords: 'Vuesp' }),
    'Turn on Vuesp now.',
  );
  assert.equal(
    applyVoiceDictionary('Turn on usp now.', { customWords: 'Vuesp' }),
    'Turn on Vuesp now.',
  );
  assert.equal(
    applyVoiceDictionary('turn on vsp now', { customWords: 'Vuesp' }),
    'turn on Vuesp now',
  );
  assert.equal(
    applyVoiceDictionary('turn on vuesp now', { customWords: 'Vuesp' }),
    'turn on Vuesp now',
  );
  assert.equal(
    applyVoiceDictionary('Turn on tests now.', { customWords: 'Vuesp' }),
    'Turn on tests now.',
  );
  assert.equal(
    applyVoiceDictionary('us ok', { customWords: 'Vuesp' }),
    'us ok',
  );
  assert.equal(
    applyVoiceDictionary('включи вьюс', { customWords: 'Вьюэсп' }),
    'включи Вьюэсп',
  );
  // Different scripts are never compared.
  assert.equal(
    applyVoiceDictionary('включи вьюс', { customWords: 'Vuesp' }),
    'включи вьюс',
  );
});

test('applyVoiceDictionary leaves tied fuzzy candidates unchanged and handles phrases', () => {
  assert.equal(
    applyVoiceDictionary('a hat here', { customWords: 'cat, bat' }),
    'a hat here',
  );
  assert.equal(
    applyVoiceDictionary('open vuesp   hub now', { customWords: 'Vuesp Hub' }),
    'open Vuesp Hub now',
  );
  assert.equal(
    applyVoiceDictionary('open Vuesp hub now', { customWords: 'Vuesp Hub' }),
    'open Vuesp Hub now',
  );
});

test('applyVoiceDictionary combines replacements and dictionary and keeps empty input stable', () => {
  assert.equal(
    applyVoiceDictionary('Open the views pub.', {
      customWords: 'Vuesp',
      replacements: 'views pub = vuesp',
    }),
    'Open the Vuesp.',
  );
  assert.equal(
    applyVoiceDictionary('Open the views pub.', {
      replacements: 'views pub = Vuesp',
    }),
    'Open the Vuesp.',
  );
  assert.equal(applyVoiceDictionary('Turn on VSP now.', {}), 'Turn on VSP now.');
  assert.equal(applyVoiceDictionary('', { customWords: 'Vuesp' }), '');
});

test('buildAsrPrompt builds a limited prompt from custom words', () => {
  assert.equal(buildAsrPrompt(''), '');
  assert.equal(buildAsrPrompt('# only comment'), '');
  assert.equal(buildAsrPrompt('vuesp, GigaEdge\nOllama'), 'Словарь: vuesp, GigaEdge, Ollama');
  const longPrompt = buildAsrPrompt(Array.from({ length: 100 }, (_, index) => `word${index}`).join(', '));
  assert.ok(longPrompt.length <= 500);
  assert.ok(longPrompt.startsWith('Словарь: word0'));
});
