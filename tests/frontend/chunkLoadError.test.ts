import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isChunkLoadError } from '@/utils/chunkLoadError.ts';

test('recognizes common dynamic import and chunk loading errors', () => {
  const messages = [
    'Failed to fetch dynamically imported module: http://localhost/assets/panels.js',
    'Importing a module script failed.',
    'error loading dynamically imported module',
    'Loading chunk 42 failed.',
    'Expected a JavaScript-or-Wasm module script but the server responded with a MIME type of "text/html".',
    'Refused to execute script because its MIME type ("text/html") is not executable',
    'ChunkLoadError: Loading chunk vendors failed',
    'Unable to preload CSS for /assets/app.css',
  ];

  for (const message of messages) {
    assert.equal(isChunkLoadError(message), true, message);
  }
});

test('reads error objects, nested causes and vite preload event payloads', () => {
  const error = new Error('Failed to fetch dynamically imported module');
  const withCause = new Error('outer', { cause: new Error('Importing a module script failed') });
  const event = { payload: new Error('error loading dynamically imported module') };

  assert.equal(isChunkLoadError(error), true);
  assert.equal(isChunkLoadError(withCause), true);
  assert.equal(isChunkLoadError(event), true);
});

test('does not flag unrelated errors', () => {
  assert.equal(isChunkLoadError('NetworkError when attempting to fetch resource.'), false);
  assert.equal(isChunkLoadError(new Error('Request failed with status 500')), false);
  assert.equal(isChunkLoadError(undefined), false);
  assert.equal(isChunkLoadError(null), false);
  assert.equal(isChunkLoadError(42), false);
});
