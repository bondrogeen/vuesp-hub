import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildDeviceLabels } from '@/utils/deviceLabels.ts';
import type { IDeviceListItem } from '@/types';

const listItem = (name: string, id?: number, legacyId?: number): IDeviceListItem => ({
  ...(id === undefined ? {} : { id }),
  ...(legacyId === undefined ? {} : { legacyId }),
  ip: '192.0.2.1',
  name,
});

test('builds labels from snapshot info names first', () => {
  const labels = buildDeviceLabels(
    {
      '0000002A': { info: { name: '  Lamp  ' } },
      '0000002B': { info: { name: 'Relay' } },
    },
    [listItem('List lamp', 42, 42), listItem('List relay', 43, 43)],
  );

  assert.deepEqual(labels, {
    'devices.0000002A': '0000002A (Lamp)',
    'devices.0000002B': '0000002B (Relay)',
  });
});

test('falls back to list name by legacyId or id and keeps bare hex without a name', () => {
  const labels = buildDeviceLabels(
    {
      '0000002A': { info: { name: '   ' } },
      '0000002B': {},
      '0000002C': { info: { name: 42 } },
    },
    [
      listItem('Legacy lamp', 7, 42),
      listItem('Id relay', 43),
      listItem('   ', 44, 44),
    ],
  );

  assert.deepEqual(labels, {
    'devices.0000002A': '0000002A (Legacy lamp)',
    'devices.0000002B': '0000002B (Id relay)',
    'devices.0000002C': '0000002C',
  });
});

test('handles empty snapshots and malformed hex keys', () => {
  assert.deepEqual(buildDeviceLabels({}, [listItem('Lamp', 42, 42)]), {});
  assert.deepEqual(
    buildDeviceLabels({ 'not-hex': { info: { name: 'Bad' } }, '0000002A': { info: 'bad' } }, []),
    {
      'devices.not-hex': 'not-hex (Bad)',
      'devices.0000002A': '0000002A',
    },
  );
});
