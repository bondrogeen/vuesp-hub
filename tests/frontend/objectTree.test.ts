import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  formatLeafValue,
  formatObjectPath,
  isObjectBranch,
  objectEntries,
  sortedObjectEntries,
} from '@/utils/objectTree.ts';

const keys = (entries: Array<[string, unknown]>): string[] => entries.map(([key]) => key);

test('detects object and array branches', () => {
  assert.equal(isObjectBranch({}), true);
  assert.equal(isObjectBranch([]), true);
  assert.equal(isObjectBranch(null), false);
  assert.equal(isObjectBranch('text'), false);
  assert.equal(isObjectBranch(42), false);
});

test('returns object and array entries with string keys', () => {
  assert.deepEqual(objectEntries({ name: 'lamp', value: 1 }), [['name', 'lamp'], ['value', 1]]);
  assert.deepEqual(objectEntries(['a', 'b']), [['0', 'a'], ['1', 'b']]);
});

test('formats dotted object paths', () => {
  assert.equal(formatObjectPath(['devices', '00C49279', 'info', 'name']), 'devices.00C49279.info.name');
});

test('formats leaf values for display', () => {
  assert.equal(formatLeafValue('lamp'), 'lamp');
  assert.equal(formatLeafValue(''), '""');
  assert.equal(formatLeafValue(0), '0');
  assert.equal(formatLeafValue(false), 'false');
  assert.equal(formatLeafValue(null), 'null');
  assert.equal(formatLeafValue(undefined), 'undefined');
  assert.equal(formatLeafValue([1, 2]), '[]');
  assert.equal(formatLeafValue({ a: 1 }), '{}');
});

test('sorts devices by label name case-insensitively with numeric order and falls back to hex', () => {
  const labels = {
    'devices.00000001': '00000001 (alpha)',
    'devices.00000005': '00000005 (Alpha)',
    'devices.00000003': '00000003 (Alpha 10)',
    'devices.00000002': '00000002 (alpha 2)',
    'devices.00000004': '00000004 (Beta)',
  };
  const items = {
    '00000005': {},
    '00000004': {},
    '00000003': {},
    '00000002': {},
    '00000001': {},
  };

  assert.deepEqual(
    keys(sortedObjectEntries(items, { pathParts: ['devices'], labels })),
    ['00000001', '00000005', '00000002', '00000003', '00000004'],
  );

  assert.deepEqual(
    keys(sortedObjectEntries({ '0000000B': {}, '0000000A': {} }, { pathParts: ['devices'], labels: {} })),
    ['0000000A', '0000000B'],
  );
});

test('sorts device sections by fixed priority and then alphabetically', () => {
  const sections = {
    zeta: {},
    alpha: {},
    custom: {},
    discovery: {},
    thermal: {},
    sensors: {},
    state: {},
    androidstate: {},
    slots: {},
    dallas: {},
    ports: {},
    info: {},
    device: {},
    modbus: {},
  };

  assert.deepEqual(
    keys(sortedObjectEntries(sections, { pathParts: ['devices', '0000002A'] })),
    [
      'device',
      'info',
      'ports',
      'dallas',
      'slots',
      'state',
      'androidstate',
      'sensors',
      'thermal',
      'discovery',
      'alpha',
      'custom',
      'modbus',
      'zeta',
    ],
  );
});

test('sorts ports and slots numerically and preserves order inside port or slot objects', () => {
  assert.deepEqual(
    keys(sortedObjectEntries({ 10: {}, abc: {}, 2: {}, 1: {} }, { pathParts: ['devices', '0000002A', 'ports'] })),
    ['1', '2', '10', 'abc'],
  );
  assert.deepEqual(
    keys(sortedObjectEntries({ 10: {}, 2: {}, 0: {} }, { pathParts: ['devices', '0000002A', 'slots'] })),
    ['0', '2', '10'],
  );

  const structure = { z: 1, a: 2, m: 3 };
  assert.deepEqual(keys(sortedObjectEntries(structure, { pathParts: ['devices', '0000002A', 'ports', '4'] })), ['z', 'a', 'm']);
  assert.deepEqual(keys(sortedObjectEntries(structure, { pathParts: ['devices', '0000002A', 'ports', '4', 'nested'] })), ['z', 'a', 'm']);
  assert.deepEqual(keys(sortedObjectEntries(structure, { pathParts: ['devices', '0000002A', 'slots', '0'] })), ['z', 'a', 'm']);
});

test('sorts dallas dictionary keys as hex strings and preserves order inside entries', () => {
  assert.deepEqual(
    keys(sortedObjectEntries({ ff: {}, 10: {}, '0a': {} }, { pathParts: ['devices', '0000002A', 'dallas'] })),
    ['0a', '10', 'ff'],
  );
  assert.deepEqual(
    keys(sortedObjectEntries({ z: 1, a: 2 }, { pathParts: ['devices', '0000002A', 'dallas', '280102'] })),
    ['z', 'a'],
  );
});

test('preserves original field order inside known structure sections and their nested objects', () => {
  const sections = [
    'info',
    'device',
    'state',
    'androidstate',
    'sensors',
    'thermal',
    'discovery',
    'modbus',
    'modbusbank',
    'modbusprofile',
    'modbusraw',
    'scriptcmd',
    'scriptstatus',
    'serialport',
    'vars',
    'buffer',
  ];
  const structure = { z: 1, a: 2, m: 3 };

  for (const section of sections) {
    assert.deepEqual(
      keys(sortedObjectEntries(structure, { pathParts: ['devices', '0000002A', section] })),
      ['z', 'a', 'm'],
      `${section} must preserve field order`,
    );
  }

  assert.deepEqual(
    keys(sortedObjectEntries(structure, { pathParts: ['devices', '0000002A', 'sensors', 'nested', 'deep'] })),
    ['z', 'a', 'm'],
  );
});

test('sorts generic objects alphabetically with numeric order and preserves arrays', () => {
  assert.deepEqual(
    keys(sortedObjectEntries({ 10: 1, 2: 2, b: 3, a: 4 }, { pathParts: ['devices', '0000002A', 'custom'] })),
    ['2', '10', 'a', 'b'],
  );
  assert.deepEqual(
    keys(sortedObjectEntries({ b: 1, a: 2 }, { pathParts: [] })),
    ['a', 'b'],
  );
  assert.deepEqual(
    sortedObjectEntries(['b', 'a', 'c'], { pathParts: ['devices', '0000002A', 'ports'] }),
    [['0', 'b'], ['1', 'a'], ['2', 'c']],
  );
});

test('does not mutate input objects or nested entry order', () => {
  const input = { 10: { b: 1, a: 2 }, 2: { d: 1, c: 2 }, a: 3 };
  const originalTop = Object.keys(input);
  const originalTen = Object.keys(input[10]);
  const originalTwo = Object.keys(input[2]);

  const sorted = sortedObjectEntries(input, { pathParts: ['devices', '0000002A', 'ports'] });

  assert.deepEqual(keys(sorted), ['2', '10', 'a']);
  assert.deepEqual(Object.keys(input), originalTop);
  assert.deepEqual(Object.keys(input[10]), originalTen);
  assert.deepEqual(Object.keys(input[2]), originalTwo);
});
