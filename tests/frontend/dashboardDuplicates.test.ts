import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findDuplicateTileIds } from '@/utils/dashboardDuplicates.ts';

test('finds duplicated tile ids once in first-seen order', () => {
  const items = [
    { id: 'relay' },
    { id: 'temp' },
    { id: 'relay' },
    { id: 'relay' },
    { id: 'hum' },
    { id: 'temp' },
  ];

  assert.deepEqual(findDuplicateTileIds(items), ['relay', 'temp']);
});

test('ignores empty and malformed tile entries', () => {
  const items = [
    null,
    undefined,
    'relay',
    42,
    [],
    {},
    { id: '' },
    { id: '   ' },
    { id: 7 },
    { id: { value: 'relay' } },
    { id: ' relay ' },
    { id: 'relay' },
  ];

  assert.deepEqual(findDuplicateTileIds(items), ['relay']);
});

test('returns an empty list when there are no duplicates', () => {
  assert.deepEqual(findDuplicateTileIds([]), []);
  assert.deepEqual(findDuplicateTileIds([{ id: 'relay' }, { id: 'temp' }, { id: '' }]), []);
});
