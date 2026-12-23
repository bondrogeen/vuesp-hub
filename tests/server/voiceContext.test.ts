import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CONTEXT_HEAD,
  renderContext,
  renderEntityContext,
  yamlScalar,
} from '@server/modules/voice/context.ts';
import type { IHaEntity } from '@server/modules/voice/mapping.ts';

test('yamlScalar renders numbers without a forced decimal suffix and quotes only ambiguous text', () => {
  assert.equal(yamlScalar(22), '22');
  assert.equal(yamlScalar(0), '0');
  assert.equal(yamlScalar(-4), '-4');
  assert.equal(yamlScalar(22.5), '22.5');
  assert.equal(yamlScalar(Number.NaN), '');
  assert.equal(yamlScalar(Number.POSITIVE_INFINITY), '');
  assert.equal(yamlScalar(null), '');
  assert.equal(yamlScalar(undefined), '');
  assert.equal(yamlScalar(true), 'true');
  assert.equal(yamlScalar([1, 2, 3]), '[1, 2, 3]');
  assert.equal(yamlScalar('Кухня'), 'Кухня');
  assert.equal(yamlScalar('on'), "'on'");
  assert.equal(yamlScalar('22'), "'22'");
  assert.equal(yamlScalar('room: 1'), "'room: 1'");
  assert.equal(yamlScalar("O'Reilly"), "'O''Reilly'");
});

test('renders context without trailing spaces for an empty area and keeps numeric attributes bare', () => {
  const entity: IHaEntity = {
    id: 'light.dev_1_lamp',
    objectId: 'dev_1_lamp',
    name: 'Lamp',
    domain: 'light',
    area: '',
    deviceId: 'dev-1',
    sourceKey: 'lamp',
    state: 'on',
    attributes: {
      brightness: 128,
      brightness_pct: 50,
      rgb_color: [255, 0, 0],
      device_class: null,
    },
  };

  const lines = renderEntityContext(entity);
  assert.deepEqual(lines, [
    '- names: Lamp',
    '  domain: light',
    "  state: 'on'",
    '  areas:',
    '  attributes:',
    '    brightness: 128',
    '    brightness_pct: 50',
    '    rgb_color: [255, 0, 0]',
    '    device_class:',
  ]);
  for (const line of lines) {
    assert.equal(/\s$/.test(line), false, `unexpected trailing whitespace in ${JSON.stringify(line)}`);
  }

  const context = renderContext([entity]);
  assert.ok(context.startsWith(CONTEXT_HEAD));
  assert.equal(context, CONTEXT_HEAD + `${lines.join('\n')}\n`);
});
