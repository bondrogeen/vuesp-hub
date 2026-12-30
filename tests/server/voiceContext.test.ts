import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CONTEXT_HEAD,
  renderCompactEntityContext,
  renderContext,
  renderEntityContext,
  renderVoicePromptContext,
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

const compactEntity = (
  overrides: Partial<IHaEntity> & Pick<IHaEntity, 'id' | 'name' | 'domain' | 'area'>,
): IHaEntity => ({
  objectId: overrides.id,
  deviceId: 'dev-1',
  sourceKey: overrides.id,
  state: 'on',
  attributes: {},
  ...overrides,
});

test('renderCompactEntityContext renders state, unit, area and control on one line', () => {
  const light = compactEntity({
    id: 'light.hall',
    name: 'Свет',
    domain: 'light',
    area: 'Зал',
    state: 'on',
    write: { deviceId: 'dev-1', entityKey: 'light.hall', kind: 'bool' },
  });
  const sensor = compactEntity({
    id: 'sensor.temp',
    name: 'Температура',
    domain: 'sensor',
    area: 'Зал',
    state: '22.5',
    attributes: { unit_of_measurement: '°C' },
  });
  const stateWithUnit = compactEntity({
    id: 'sensor.warm',
    name: 'Тёплый датчик',
    domain: 'sensor',
    area: '',
    state: '22 °C',
    attributes: { unit_of_measurement: '°C' },
  });
  const empty = compactEntity({
    id: 'sensor.hum',
    name: '',
    domain: 'sensor',
    area: '',
    state: '',
    attributes: { unit_of_measurement: '%' },
  });

  const text = renderCompactEntityContext([light, sensor, stateWithUnit, empty]);
  assert.deepEqual(text.split('\n'), [
    '- Свет (light, зона: Зал, состояние: on, управление: вкл/выкл)',
    '- Температура (sensor, зона: Зал, состояние: 22.5 °C, только чтение)',
    '- Тёплый датчик (sensor, зона: -, состояние: 22 °C, только чтение)',
    '- sensor.hum (sensor, зона: -, состояние: %, только чтение)',
  ]);

  const before = renderContext([light, sensor]);
  renderCompactEntityContext([light, sensor]);
  assert.equal(renderContext([light, sensor]), before);
});

test('renderCompactEntityContext collapses newlines and tabs in name, area and state', () => {
  const entities = [
    compactEntity({
      id: 'light.multiline',
      name: 'Свет\nна\tкухне',
      domain: 'light',
      area: 'Зал\tу\nокна',
      state: 'on\n\tready',
      attributes: { unit_of_measurement: ' \n% ' },
    }),
    compactEntity({
      id: 'sensor.multiline',
      name: 'Датчик\n2',
      domain: 'sensor',
      area: 'Кухня\tюг',
      state: '22\n°C',
    }),
  ];

  const text = renderCompactEntityContext(entities);
  assert.deepEqual(text.split('\n'), [
    '- Свет на кухне (light, зона: Зал у окна, состояние: on ready %, только чтение)',
    '- Датчик 2 (sensor, зона: Кухня юг, состояние: 22 °C, только чтение)',
  ]);
});

test('renderVoicePromptContext renders device lines and deduplicated states', () => {
  const entities = [
    compactEntity({
      id: 'light.hall',
      name: ' Свет\nна\tкухне ',
      domain: 'light',
      area: ' Зал\tу\nокна ',
      state: 'on\n\tready',
    }),
    compactEntity({
      id: 'sensor.temp',
      name: 'Температура',
      domain: 'sensor',
      area: '',
      state: '22.5',
      attributes: { unit_of_measurement: '°C' },
    }),
    compactEntity({
      id: 'sensor.warm',
      name: 'Тёплый датчик',
      domain: 'sensor',
      area: '',
      state: '22 °C',
      attributes: { unit_of_measurement: '°C' },
    }),
    compactEntity({
      id: 'sensor.empty',
      name: '',
      domain: 'sensor',
      area: '',
      state: '',
      attributes: { unit_of_measurement: '%' },
    }),
  ];

  assert.deepEqual(renderVoicePromptContext(entities), {
    devices: [
      '- Свет на кухне | Зал у окна',
      '- Температура',
      '- Тёплый датчик',
      '- sensor.empty',
    ].join('\n'),
    states: 'Температура=22.5 °C; Тёплый датчик=22 °C',
  });
});

test('renderVoicePromptContext limits states to sensor domains by default and allows override', () => {
  const entities = [
    compactEntity({ id: 'light.hall', name: 'Свет', domain: 'light', area: 'Зал', state: 'on' }),
    compactEntity({ id: 'switch.relay', name: 'Реле', domain: 'switch', area: 'Зал', state: 'off' }),
    compactEntity({ id: 'valve.hall', name: 'Клапан', domain: 'valve', area: 'Зал', state: 'open' }),
    compactEntity({
      id: 'sensor.temp',
      name: 'Температура',
      domain: 'sensor',
      area: 'Зал',
      state: '22.5',
      attributes: { unit_of_measurement: '°C' },
    }),
    compactEntity({ id: 'binary_sensor.door', name: 'Дверь', domain: 'binary_sensor', area: 'Зал', state: 'on' }),
  ];

  const defaults = renderVoicePromptContext(entities);
  assert.equal(defaults.devices, [
    '- Свет | Зал',
    '- Реле | Зал',
    '- Клапан | Зал',
    '- Температура | Зал',
    '- Дверь | Зал',
  ].join('\n'));
  assert.equal(defaults.states, 'Температура=22.5 °C; Дверь=on');

  assert.equal(
    renderVoicePromptContext(entities, { stateDomains: ['light'] }).states,
    'Свет=on',
  );
  assert.equal(
    renderVoicePromptContext(entities, { stateDomains: ['light', 'valve'] }).states,
    'Свет=on; Клапан=open',
  );
  assert.equal(renderVoicePromptContext(entities, { stateDomains: [] }).states, '');
});

test('renderVoicePromptContext enforces default and custom limits', () => {
  const many = Array.from({ length: 45 }, (_, index) => compactEntity({
    id: `sensor.s${index}`,
    name: `Датчик ${index}`,
    domain: 'sensor',
    area: '',
    state: '1',
  }));
  const defaults = renderVoicePromptContext(many);
  assert.equal(defaults.devices.split('\n').length, 40);
  assert.ok(defaults.devices.length <= 2_000);
  assert.ok(defaults.states.length <= 3_000);

  const longNames = Array.from({ length: 30 }, (_, index) => compactEntity({
    id: `sensor.l${index}`,
    name: `Датчик ${index} ${'x'.repeat(100)}`,
    domain: 'sensor',
    area: '',
    state: '',
  }));
  const longNameResult = renderVoicePromptContext(longNames);
  assert.ok(longNameResult.devices.length <= 2_000);
  assert.ok(longNameResult.devices.split('\n').length < 30);
  assert.equal(longNameResult.states, '');

  const longStates = Array.from({ length: 45 }, (_, index) => compactEntity({
    id: `sensor.t${index}`,
    name: `Д${index}`,
    domain: 'sensor',
    area: '',
    state: 'x'.repeat(150),
  }));
  const longStateResult = renderVoicePromptContext(longStates);
  assert.ok(longStateResult.states.length <= 3_000);
  assert.ok(longStateResult.states.split('; ').length < 45);

  const short = [
    compactEntity({ id: 'sensor.one', name: 'Датчик 1', domain: 'sensor', area: '', state: '22' }),
    compactEntity({ id: 'sensor.two', name: 'Датчик 2', domain: 'sensor', area: '', state: '23' }),
    compactEntity({ id: 'sensor.three', name: 'Датчик 3', domain: 'sensor', area: '', state: '24' }),
  ];
  assert.deepEqual(
    renderVoicePromptContext(short, { maxDevices: 2, maxDeviceChars: 15, maxStateChars: 20 }),
    { devices: '- Датчик 1', states: 'Датчик 1=22' },
  );
});

test('renderCompactEntityContext caps entity count and total chars without mutating input', () => {
  const entities = Array.from({ length: 45 }, (_, index) => compactEntity({
    id: `sensor.s${index}`,
    name: `Датчик ${index}`,
    domain: 'sensor',
    area: 'Зал',
    state: String(index),
  }));
  const snapshot = structuredClone(entities);

  const defaultText = renderCompactEntityContext(entities);
  assert.equal(defaultText.split('\n').length, 40);
  assert.ok(defaultText.length <= 4_000);

  assert.equal(renderCompactEntityContext(entities, { maxEntities: 2 }).split('\n').length, 2);

  const charLimited = renderCompactEntityContext(entities, { maxEntities: 40, maxChars: 90 });
  assert.ok(charLimited.length > 0);
  assert.ok(charLimited.length <= 90);
  assert.ok(charLimited.split('\n').length < 40);
  assert.ok(charLimited.split('\n').every(line => line.startsWith('- Датчик ')));

  assert.deepEqual(entities, snapshot);
});
