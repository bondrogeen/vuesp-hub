import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { IActionResult } from '@core/application/actionService.ts';
import type { IEntity, IGetChannel, ISetChannel } from '@core/application/objectRegistry.ts';
import { CONTEXT_HEAD, CONTEXT_URI } from '@server/modules/voice/context.ts';
import { mapSnapshotToEntities, type IHaEntity, type IVoiceSnapshot } from '@server/modules/voice/mapping.ts';
import {
  callVoiceTool,
  filterTargets,
  handleMcpMessage,
  isBroadcastUtterance,
  isEntityMentionedInText,
  isTextMentionedInText,
  listVoiceTools,
  normalizeMatchText,
  READ_TOOL,
  resolveNameFilter,
  TOOLS,
  type IMcpDeps,
} from '@server/modules/voice/mcp.ts';

const read = (value: unknown, display?: unknown): IGetChannel => ({
  value,
  ...(display === undefined ? {} : { display }),
  status: 'live',
  updatedAt: 1,
  lastChanged: 1,
});

const write = (constraints: NonNullable<ISetChannel['constraints']> = {}): ISetChannel => ({
  kind: 'native',
  pending: false,
  status: 'idle',
  ack: 'state',
  queue: false,
  constraints,
});

const entity = (
  deviceId: string,
  key: string,
  name: string,
  overrides: Partial<IEntity> = {},
): IEntity => ({
  id: `${deviceId}/${key}`,
  deviceId,
  key,
  name,
  type: 'info',
  entityType: 'sensor',
  available: true,
  ...overrides,
});

const openCloseItems = [
  { name: 'Открыть', value: 'open' },
  { name: 'Закрыть', value: 'close' },
];

const buildEntities = (): IHaEntity[] => {
  const snapshot: IVoiceSnapshot = {
    devices: [
      {
        deviceId: 'dev-1',
        name: 'Kitchen panel',
        online: true,
        entities: [
          entity('dev-1', 'light.kitchen', 'Свет на кухне', {
            type: 'button',
            entityType: 'switch',
            icon: 'mdi:lightbulb',
            get: read(true),
            set: write(),
          }),
          entity('dev-1', 'light.dimmer', 'Бра', {
            type: 'dimmer',
            entityType: 'number',
            icon: 'mdi:bulb',
            get: read(20),
            set: write({ min: 10, max: 110, step: 5 }),
          }),
          entity('dev-1', 'light.range', 'Ночник', {
            type: 'dimmer',
            entityType: 'number',
            icon: 'mdi:bulb',
            get: read(128),
            set: write({ min: 0, max: 255, step: 1 }),
          }),
          entity('dev-1', 'switch.socket', 'Розетка', {
            type: 'switch',
            entityType: 'switch',
            icon: 'mdi:socket',
            get: read(true),
            set: write(),
          }),
          entity('dev-1', 'cover.command', 'Шторы', {
            type: 'list',
            entityType: 'select',
            icon: 'mdi:curtains',
            get: read('closed'),
            set: write({ items: openCloseItems }),
          }),
          entity('dev-1', 'cover.position', 'Позиция штор', {
            type: 'dimmer',
            entityType: 'number',
            get: read(40),
            set: write({ min: 0, max: 100, step: 5 }),
          }),
          entity('dev-1', 'valve', 'Клапан', {
            type: 'list',
            entityType: 'select',
            icon: 'mdi:valve',
            get: read('open'),
            set: write({ items: openCloseItems }),
          }),
          entity('dev-1', 'sensor.temp', 'Температура', {
            get: read(22, '22 °C'),
          }),
        ],
      },
      {
        deviceId: 'dev-2',
        name: 'Bedroom panel',
        online: true,
        entities: [
          entity('dev-2', 'light.bedroom', 'Спальня свет', {
            type: 'button',
            entityType: 'switch',
            icon: 'mdi:lightbulb',
            get: read(false),
            set: write(),
          }),
          entity('dev-2', 'switch.heater', 'Розетка спальни', {
            type: 'switch',
            entityType: 'switch',
            icon: 'mdi:socket',
            get: read(false),
            set: write(),
          }),
          entity('dev-2', 'cover.bed', 'Жалюзи', {
            type: 'list',
            entityType: 'select',
            icon: 'mdi:blinds',
            get: read('closed'),
            set: write({ items: openCloseItems }),
          }),
        ],
      },
    ],
  };
  return mapSnapshotToEntities(snapshot, { 'dev-1': 'Kitchen', 'dev-2': 'Bedroom' });
};

interface IExecuteCall {
  deviceId: string;
  entityKey: string;
  value: unknown;
}

interface IExecuteResultConfig {
  status?: IActionResult['status'];
  pending?: boolean;
  errorMessage?: string;
}

const createDeps = (entities: IHaEntity[] = buildEntities()) => {
  const calls: IExecuteCall[] = [];
  let resultConfig: IExecuteResultConfig = {};
  const deps: IMcpDeps = {
    loadEntities: async () => entities,
    execute: async (input): Promise<IActionResult> => {
      calls.push({ ...input });
      const status = resultConfig.status ?? 'accepted';
      const pending = resultConfig.pending ?? false;
      return {
        requestId: `r-${calls.length}`,
        status,
        pending,
        commands: [],
        ...(resultConfig.errorMessage === undefined
          ? {}
          : { error: { code: status, message: resultConfig.errorMessage, at: 1 } }),
        at: 1,
      };
    },
  };
  return {
    deps,
    calls,
    setResult(config: IExecuteResultConfig) {
      resultConfig = { ...config };
    },
  };
};

const createFailingDeps = (entities: IHaEntity[], failures: Record<string, string>) => {
  const calls: IExecuteCall[] = [];
  const deps: IMcpDeps = {
    loadEntities: async () => entities,
    execute: async (input) => {
      calls.push({ deviceId: input.deviceId, entityKey: input.entityKey, value: input.value });
      const failure = failures[input.entityKey];
      if (failure !== undefined) {
        return { status: 'failed', pending: false, error: { message: failure } };
      }
      return { status: 'accepted', pending: false };
    },
  };
  return { deps, calls };
};

const rpc = async (
  message: Record<string, unknown>,
  context = createDeps(),
) => handleMcpMessage({ jsonrpc: '2.0', ...message }, context.deps);

const callTool = async (
  name: string,
  args: Record<string, unknown>,
  context = createDeps(),
) => {
  const response = await rpc({ id: 1, method: 'tools/call', params: { name, arguments: args } }, context);
  assert.equal(response.status, 200);
  const result = (response.body as { result: { content: Array<{ text: string }>; isError: boolean } }).result;
  return { ...result, text: result.content[0]!.text };
};

const haEntity = (
  overrides: Partial<IHaEntity> & Pick<IHaEntity, 'id' | 'name' | 'domain' | 'area'>,
): IHaEntity => ({
  objectId: overrides.id,
  deviceId: 'dev-1',
  sourceKey: overrides.id,
  state: 'off',
  attributes: {},
  ...overrides,
});

const homeEntities = (): IHaEntity[] => [
  haEntity({ id: 'light.hall', name: 'Свет', domain: 'light', area: 'Зал' }),
  haEntity({ id: 'light.kitchen', name: 'Свет на кухне', domain: 'light', area: 'Кухня' }),
  haEntity({
    id: 'light.chandelier',
    name: 'Потолочный светильник',
    domain: 'light',
    area: 'Гостиная',
    attributes: { aliases: ['Люстра'] },
  }),
  haEntity({ id: 'sensor.hall', name: 'Температура', domain: 'sensor', area: 'Зал', state: '22' }),
  haEntity({ id: 'switch.socket', name: 'Розетка', domain: 'switch', area: 'Кухня' }),
  haEntity({ id: 'switch.bedroom', name: 'Розетка спальни', domain: 'switch', area: 'Спальня' }),
];

test('filterTargets normalizes homoglyphs, Russian endings and token matching', () => {
  const entities = homeEntities();

  assert.deepEqual(filterTargets(entities, { area: 'Zал' }).map(item => item.id), ['light.hall', 'sensor.hall']);
  assert.deepEqual(filterTargets(entities, { area: 'зале' }).map(item => item.id), ['light.hall', 'sensor.hall']);
  assert.deepEqual(filterTargets(entities, { name: 'Cвет' }).map(item => item.id), ['light.hall']);
  assert.deepEqual(filterTargets(entities, { name: 'свет' }).map(item => item.id), ['light.hall']);
  assert.deepEqual(filterTargets(entities, { name: 'свет на кух' }).map(item => item.id), ['light.kitchen']);

  // Exact name wins over partial matches for the same query.
  assert.deepEqual(filterTargets(entities, { name: 'Розетка' }).map(item => item.id), ['switch.socket']);

  // Aliases participate in name matching.
  assert.deepEqual(filterTargets(entities, { name: 'люстра' }).map(item => item.id), ['light.chandelier']);
  assert.deepEqual(filterTargets(entities, { name: 'люстрой' }).map(item => item.id), ['light.chandelier']);
});

test('filterTargets returns all entities for empty filters and preserves Latin names', () => {
  const entities = [
    ...homeEntities(),
    haEntity({ id: 'light.latin', name: 'Light', domain: 'light', area: 'Hall' }),
  ];

  assert.deepEqual(filterTargets(entities, {}).map(item => item.id), entities.map(item => item.id));
  assert.deepEqual(
    filterTargets(entities, { name: '', area: '' }).map(item => item.id),
    entities.map(item => item.id),
  );
  assert.deepEqual(
    filterTargets(entities, { name: '   ' }).map(item => item.id),
    entities.map(item => item.id),
  );

  const matched = filterTargets(entities, { name: 'Light' });
  assert.deepEqual(matched.map(item => item.id), ['light.latin']);
  assert.equal(matched[0]?.name, 'Light');
});

test('resolveNameFilter strips wildcard prefixes and generic target tokens', () => {
  assert.equal(resolveNameFilter('all'), '');
  assert.equal(resolveNameFilter('все'), '');
  assert.equal(resolveNameFilter('всё'), '');
  assert.equal(resolveNameFilter('  все  '), '');
  assert.equal(resolveNameFilter('все реле'), 'реле');
  assert.equal(resolveNameFilter('все все Реле 2'), 'Реле 2');
  assert.equal(resolveNameFilter('все устройства'), '');
  assert.equal(resolveNameFilter('все устройство'), '');
  assert.equal(resolveNameFilter('все приборы'), '');
  assert.equal(resolveNameFilter('все девайсы'), '');
  assert.equal(resolveNameFilter('Свет на кухне'), 'Свет на кухне');
  assert.equal(resolveNameFilter('  Реле 2 '), 'Реле 2');
  assert.equal(resolveNameFilter(''), '');
  assert.equal(resolveNameFilter(undefined), '');
});

test('isEntityMentionedInText detects entity name, area and alias mentions', () => {
  const hallLight = haEntity({ id: 'light.hall', name: 'Свет', domain: 'light', area: 'Зал' });
  const relay = haEntity({ id: 'switch.relay2', name: 'Реле 2', domain: 'switch', area: '' });
  const chandelier = haEntity({
    id: 'light.chandelier',
    name: 'Потолочный светильник',
    domain: 'light',
    area: 'Гостиная',
    attributes: { aliases: ['Люстра'] },
  });

  assert.equal(isEntityMentionedInText(hallLight, 'включи свет в зале'), true);
  assert.equal(isEntityMentionedInText(hallLight, 'зале'), true);
  assert.equal(isEntityMentionedInText(relay, 'реле шесть'), true);
  assert.equal(isEntityMentionedInText(chandelier, 'включи люстру'), true);
  assert.equal(isEntityMentionedInText(relay, 'жалюзи'), false);
  assert.equal(isEntityMentionedInText(hallLight, 'закрой жалюзи'), false);
});

test('isTextMentionedInText detects needle tokens in the utterance', () => {
  assert.equal(isTextMentionedInText('Зал', 'включи свет в зале'), true);
  assert.equal(isTextMentionedInText('Реле 2', 'выключи реле'), true);
  assert.equal(isTextMentionedInText('6', 'реле 6'), true);
  assert.equal(isTextMentionedInText('Спальня', 'включи свет в зале'), false);
  assert.equal(isTextMentionedInText('6', 'реле шесть'), false);
});

test('isBroadcastUtterance detects broadcast and generic device phrases', () => {
  assert.equal(isBroadcastUtterance('выключи всё'), true);
  assert.equal(isBroadcastUtterance('все устройства'), true);
  assert.equal(isBroadcastUtterance('включи все реле'), true);
  assert.equal(isBroadcastUtterance('включи свет в зале'), false);
  assert.equal(isBroadcastUtterance('закрой жалюзи'), false);
  assert.equal(isBroadcastUtterance('выключи реле 2'), false);
});

test('filterTargets matches a wildcard-prefixed name against grouped entities', () => {
  const entities = [
    ...[2, 3, 4, 5, 6].map(index => haEntity({
      id: `switch.relay${index}`,
      name: `Реле ${index}`,
      domain: 'switch',
      area: '',
    })),
    haEntity({ id: 'light.hall', name: 'Свет', domain: 'light', area: 'Зал' }),
  ];

  assert.deepEqual(
    filterTargets(entities, { name: 'все реле' }).map(item => item.id),
    ['switch.relay2', 'switch.relay3', 'switch.relay4', 'switch.relay5', 'switch.relay6'],
  );
  assert.deepEqual(
    filterTargets(entities, { name: 'все устройства' }).map(item => item.id),
    entities.map(item => item.id),
  );
  assert.deepEqual(
    filterTargets(entities, { name: 'Rеле' }).map(item => item.id),
    ['switch.relay2', 'switch.relay3', 'switch.relay4', 'switch.relay5', 'switch.relay6'],
  );
});

test('filterTargets matches relay token aliases to relay entities', () => {
  const entities = [
    ...[2, 3, 4, 5, 6].map(index => haEntity({
      id: `switch.relay${index}`,
      name: `Реле ${index}`,
      domain: 'switch',
      area: '',
    })),
    haEntity({ id: 'light.hall', name: 'Свет', domain: 'light', area: 'Зал' }),
  ];
  const relayIds = [
    'switch.relay2',
    'switch.relay3',
    'switch.relay4',
    'switch.relay5',
    'switch.relay6',
  ];

  for (const alias of ['роли', 'равно', 'сероле', 'Rоле']) {
    assert.equal(normalizeMatchText(alias), 'реле', alias);
    assert.deepEqual(
      filterTargets(entities, { name: alias }).map(item => item.id),
      relayIds,
      alias,
    );
  }
});

test('callTool turn_off with a generic wildcard skips non-actuatable entities', async () => {
  const entities = [
    haEntity({
      id: 'light.hall',
      name: 'Свет',
      domain: 'light',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'light.hall', kind: 'bool' },
    }),
    haEntity({
      id: 'switch.relay',
      name: 'Реле',
      domain: 'switch',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'switch.relay', kind: 'bool' },
    }),
    haEntity({
      id: 'cover.shade',
      name: 'Штора',
      domain: 'cover',
      area: 'Зал',
      position: {
        deviceId: 'dev-1',
        entityKey: 'cover.position',
        kind: 'number',
        min: 0,
        max: 100,
        step: 1,
      },
    }),
    haEntity({
      id: 'valve',
      name: 'Клапан',
      domain: 'valve',
      area: 'Зал',
      write: {
        deviceId: 'dev-1',
        entityKey: 'valve',
        kind: 'enum',
        openValue: 'open',
        closeValue: 'close',
      },
    }),
    haEntity({
      id: 'sensor.battery',
      name: 'Батарея',
      domain: 'sensor',
      area: 'Зал',
      state: '80',
    }),
  ];
  const context = createDeps(entities);

  const result = await callVoiceTool('intent__HassTurnOff', { name: 'все устройства' }, context.deps);
  assert.match(result, /action_done/);
  assert.deepEqual(context.calls, [
    { deviceId: 'dev-1', entityKey: 'light.hall', value: false },
    { deviceId: 'dev-1', entityKey: 'switch.relay', value: false },
    { deviceId: 'dev-1', entityKey: 'cover.position', value: 0 },
    { deviceId: 'dev-1', entityKey: 'valve', value: 'close' },
  ]);
});

test('callTool filters an explicit mixed-name match down to actuatable entities', async () => {
  const entities = [
    haEntity({
      id: 'sensor.vuesp',
      name: 'vuesp 8266',
      domain: 'sensor',
      area: 'Зал',
      state: '1',
    }),
    haEntity({
      id: 'light.vuesp',
      name: 'vuesp 8266',
      domain: 'light',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'light.vuesp', kind: 'bool' },
    }),
  ];

  for (const [tool, expected] of [
    ['intent__HassTurnOn', true],
    ['intent__HassTurnOff', false],
  ] as const) {
    const context = createDeps(entities);
    const result = await callVoiceTool(tool, { name: 'vuesp 8266' }, context.deps);
    assert.match(result, /action_done/, tool);
    assert.deepEqual(context.calls, [
      { deviceId: 'dev-1', entityKey: 'light.vuesp', value: expected },
    ], tool);
  }
});

test('callTool tolerates partial failures across multiple turn targets', async () => {
  const entities = [
    haEntity({
      id: 'switch.relay1',
      name: 'Реле',
      domain: 'switch',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'switch.relay1', kind: 'bool' },
    }),
    haEntity({
      id: 'switch.relay2',
      name: 'Реле',
      domain: 'switch',
      area: 'Кухня',
      write: { deviceId: 'dev-1', entityKey: 'switch.relay2', kind: 'bool' },
    }),
  ];
  const context = createFailingDeps(entities, { 'switch.relay2': 'offline' });

  const result = await callVoiceTool('intent__HassTurnOff', { name: 'Реле' }, context.deps);
  assert.deepEqual(JSON.parse(result), {
    speech: {},
    response_type: 'action_done',
    data: {
      success: [{ name: 'Реле', type: 'entity', id: 'switch.relay1' }],
      failed: [{ name: 'Реле', type: 'entity', id: 'switch.relay2' }],
    },
  });
  assert.deepEqual(context.calls, [
    { deviceId: 'dev-1', entityKey: 'switch.relay1', value: false },
    { deviceId: 'dev-1', entityKey: 'switch.relay2', value: false },
  ]);
});

test('callTool still throws on single explicit failure and all-target failures', async () => {
  const single = [
    haEntity({
      id: 'switch.socket',
      name: 'Розетка',
      domain: 'switch',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'switch.socket', kind: 'bool' },
    }),
  ];
  const singleContext = createFailingDeps(single, { 'switch.socket': 'boom' });
  await assert.rejects(
    callVoiceTool('intent__HassTurnOn', { name: 'Розетка' }, singleContext.deps),
    /Розетка: boom/,
  );
  assert.equal(singleContext.calls.length, 1);

  const multi = [
    haEntity({
      id: 'switch.relay1',
      name: 'Реле',
      domain: 'switch',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'switch.relay1', kind: 'bool' },
    }),
    haEntity({
      id: 'switch.relay2',
      name: 'Реле',
      domain: 'switch',
      area: 'Кухня',
      write: { deviceId: 'dev-1', entityKey: 'switch.relay2', kind: 'bool' },
    }),
  ];
  const multiContext = createFailingDeps(multi, {
    'switch.relay1': 'first boom',
    'switch.relay2': 'second boom',
  });
  await assert.rejects(
    callVoiceTool('intent__HassTurnOn', { name: 'Реле' }, multiContext.deps),
    /Реле: first boom/,
  );
  assert.deepEqual(multiContext.calls, [
    { deviceId: 'dev-1', entityKey: 'switch.relay1', value: true },
    { deviceId: 'dev-1', entityKey: 'switch.relay2', value: true },
  ]);
});

test('callTool keeps explicit sensor errors and disables prefilter for explicit domains', async () => {
  const entities = [
    haEntity({ id: 'sensor.battery', name: 'Батарея', domain: 'sensor', area: 'Зал', state: '80' }),
    haEntity({ id: 'light.readonly', name: 'Свет', domain: 'light', area: 'Зал' }),
  ];

  const explicit = createDeps(entities);
  await assert.rejects(
    callVoiceTool('intent__HassTurnOn', { name: 'Батарея' }, explicit.deps),
    /HassTurnOn does not apply to Батарея/,
  );
  assert.equal(explicit.calls.length, 0);

  const explicitDomain = createDeps(entities);
  await assert.rejects(
    callVoiceTool('intent__HassTurnOn', { name: 'все', domain: ['light'] }, explicitDomain.deps),
    /HassTurnOn does not apply to Свет/,
  );
  assert.equal(explicitDomain.calls.length, 0);
});

test('filterTargets supports wildcards and best-tier precedence', () => {
  const entities = homeEntities();

  assert.deepEqual(
    filterTargets(entities, { name: 'all', area: 'Зал', domain: ['light'] }).map(item => item.id),
    ['light.hall'],
  );
  assert.deepEqual(
    filterTargets(entities, { name: 'все', area: 'все', domain: 'all' }).map(item => item.id),
    entities.map(item => item.id),
  );
  // Name is authoritative: exact Свет wins over the partial Свет на кухне,
  // and an unmatched area falls back to the name+domain matches.
  assert.deepEqual(
    filterTargets(entities, { name: 'Свет', area: 'Кухня', domain: ['light'] }).map(item => item.id),
    ['light.hall'],
  );
});

test('filterTargets makes name authoritative with domain and area narrowing', () => {
  const entities = [
    haEntity({ id: 'light.hall', name: 'Свет', domain: 'light', area: 'Зал' }),
    haEntity({ id: 'light.kitchen', name: 'Свет', domain: 'light', area: 'Кухня' }),
    haEntity({ id: 'switch.relay2', name: 'Реле 2', domain: 'switch', area: '' }),
    haEntity({ id: 'sensor.hall', name: 'Температура', domain: 'sensor', area: 'Зал' }),
  ];

  assert.deepEqual(
    filterTargets(entities, { name: 'Свет', area: 'Кухня', domain: ['light'] }).map(item => item.id),
    ['light.kitchen'],
  );
  assert.deepEqual(
    filterTargets(entities, { name: 'Свет', area: 'Зал' }).map(item => item.id),
    ['light.hall'],
  );
  assert.deepEqual(
    filterTargets(entities, { name: 'Свет', area: 'Спальня' }).map(item => item.id),
    ['light.hall', 'light.kitchen'],
  );
  assert.deepEqual(filterTargets(entities, { name: 'Свет', domain: ['switch'] }), []);
  assert.deepEqual(
    filterTargets(entities, { name: 'Реле 2', area: 'Зал' }).map(item => item.id),
    ['switch.relay2'],
  );

  // Without a name, area and domain filters keep their existing behavior.
  assert.deepEqual(
    filterTargets(entities, { area: 'Зал', domain: ['light'] }).map(item => item.id),
    ['light.hall'],
  );
  assert.deepEqual(
    filterTargets(entities, { area: 'зал', domain: ['sensor'] }).map(item => item.id),
    ['sensor.hall'],
  );
});

test('callVoiceTool treats a domain-token name as a domain filter fallback', async () => {
  const entities = [
    haEntity({
      id: 'light.hall',
      name: 'Свет',
      domain: 'light',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'light.hall', kind: 'bool' },
    }),
    haEntity({
      id: 'switch.hall',
      name: 'Розетка',
      domain: 'switch',
      area: 'Зал',
      write: { deviceId: 'dev-1', entityKey: 'switch.hall', kind: 'bool' },
    }),
    haEntity({
      id: 'light.kitchen',
      name: 'Свет кухни',
      domain: 'light',
      area: 'Кухня',
      write: { deviceId: 'dev-1', entityKey: 'light.kitchen', kind: 'bool' },
    }),
  ];
  const context = createDeps(entities);

  const result = await callVoiceTool('intent__HassTurnOn', { name: 'light', area: 'Зал' }, context.deps);
  assert.match(result, /action_done/);
  assert.deepEqual(context.calls, [
    { deviceId: 'dev-1', entityKey: 'light.hall', value: true },
  ]);
});

test('listVoiceTools filters tool definitions by available domains', () => {
  assert.deepEqual(listVoiceTools().map(tool => tool.name), Object.keys(TOOLS));

  const lightTools = listVoiceTools({ domains: ['light'] }).map(tool => tool.name);
  assert.deepEqual(lightTools, [
    READ_TOOL,
    'intent__HassTurnOn',
    'intent__HassTurnOff',
    'light__HassLightSet',
  ]);

  const coverTools = listVoiceTools({ domains: ['cover'] }).map(tool => tool.name);
  assert.ok(coverTools.includes('intent__HassSetPosition'));
  assert.ok(coverTools.includes('intent__HassStopMoving'));
  assert.equal(
    coverTools.some(name => name.startsWith('vacuum__') || name.startsWith('climate__') || name.startsWith('media_player__') || name === 'light__HassLightSet'),
    false,
  );

  assert.deepEqual(listVoiceTools({ domains: [] }).map(tool => tool.name), [READ_TOOL]);
  assert.deepEqual(listVoiceTools({ domains: ['unknown'] }).map(tool => tool.name), [READ_TOOL]);
  assert.deepEqual(listVoiceTools({ domains: [' LIGHT ', 'vacuum'] }).map(tool => tool.name), [
    READ_TOOL,
    'intent__HassTurnOn',
    'intent__HassTurnOff',
    'light__HassLightSet',
    'vacuum__HassVacuumStart',
    'vacuum__HassVacuumReturnToBase',
  ]);
});

test('handles MCP lifecycle methods, notifications and unknown methods', async () => {
  const context = createDeps();

  const notification = await rpc({ method: 'notifications/initialized' }, context);
  assert.equal(notification.status, 202);
  assert.equal(notification.body, undefined);

  const initialized = await rpc({
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26' },
  }, context);
  assert.equal(initialized.status, 200);
  assert.deepEqual((initialized.body as { id: number }).id, 1);
  const initResult = (initialized.body as { result: Record<string, unknown> }).result;
  assert.equal(initResult.protocolVersion, '2025-03-26');
  assert.deepEqual(initResult.capabilities, { tools: {}, resources: {} });
  assert.deepEqual(initResult.serverInfo, { name: 'vuesp-hub', version: '1' });

  const defaultVersion = await rpc({ id: 2, method: 'initialize' }, context);
  assert.equal((defaultVersion.body as { result: { protocolVersion: string } }).result.protocolVersion, '2025-06-18');

  const ping = await rpc({ id: 3, method: 'ping' }, context);
  assert.equal(ping.status, 200);
  assert.deepEqual((ping.body as { result: unknown }).result, {});

  const unknown = await rpc({ id: 4, method: 'unknown/method' }, context);
  assert.equal(unknown.status, 200);
  const error = (unknown.body as { error: { code: number; message: string } }).error;
  assert.equal(error.code, -32601);
  assert.match(error.message, /unknown method unknown\/method/);
});

test('lists the Assist MCP tools and resource endpoints', async () => {
  const context = createDeps();

  const listed = await rpc({ id: 1, method: 'tools/list' }, context);
  const tools = (listed.body as { result: { tools: Array<{ name: string; description: string; inputSchema: Record<string, any> }> } })
    .result.tools;
  assert.equal(tools.length, 12);
  assert.equal(Object.keys(TOOLS).length, 12);
  assert.deepEqual(new Set(tools.map(tool => tool.name)), new Set([
    'homeassistant__GetLiveContext',
    'intent__HassTurnOn',
    'intent__HassTurnOff',
    'intent__HassSetPosition',
    'intent__HassStopMoving',
    'light__HassLightSet',
    'vacuum__HassVacuumStart',
    'vacuum__HassVacuumReturnToBase',
    'climate__HassClimateSetTemperature',
    'media_player__HassSetVolume',
    'media_player__HassMediaPlayerMute',
    'media_player__HassMediaPlayerUnmute',
  ]));
  assert.equal(new Set(tools.map(tool => tool.name)).size, tools.length);

  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 0);
    assert.equal(tool.inputSchema.type, 'object');
    const properties = tool.inputSchema.properties as Record<string, any>;
    assert.deepEqual(properties.name, { type: 'string' });
    assert.deepEqual(properties.area, { type: 'string' });
    assert.deepEqual(properties.domain, { type: 'array', items: { type: 'string' } });
  }

  const byTool = new Map(tools.map(tool => [tool.name, tool.inputSchema.properties as Record<string, any>]));
  assert.deepEqual(byTool.get('intent__HassSetPosition')?.position, { type: 'number' });
  assert.deepEqual(byTool.get('light__HassLightSet')?.brightness, { type: 'number' });
  assert.deepEqual(byTool.get('light__HassLightSet')?.color, { type: 'string' });
  assert.deepEqual(byTool.get('light__HassLightSet')?.temperature, { type: 'number' });
  assert.deepEqual(byTool.get('climate__HassClimateSetTemperature')?.temperature, { type: 'number' });
  assert.deepEqual(byTool.get('media_player__HassSetVolume')?.volume_level, { type: 'number' });

  const resources = await rpc({ id: 2, method: 'resources/list' }, context);
  assert.deepEqual(
    (resources.body as { result: { resources: unknown[] } }).result.resources,
    [{ uri: CONTEXT_URI, name: 'Assist context', mimeType: 'text/plain' }],
  );

  const templates = await rpc({ id: 3, method: 'resources/templates/list' }, context);
  assert.deepEqual(
    (templates.body as { result: { resourceTemplates: unknown[] } }).result.resourceTemplates,
    [],
  );
});

test('resources/read renders the Live Context document', async () => {
  const entities = buildEntities();
  const context = createDeps(entities);

  const response = await rpc({ id: 1, method: 'resources/read', params: { uri: CONTEXT_URI } }, context);
  assert.equal(response.status, 200);
  const contents = (response.body as {
    result: { contents: Array<{ uri: string; mimeType: string; text: string }> };
  }).result.contents;
  assert.equal(contents.length, 1);
  assert.equal(contents[0]!.uri, CONTEXT_URI);
  assert.equal(contents[0]!.mimeType, 'text/plain');
  const text = contents[0]!.text;
  assert.ok(text.startsWith('Live Context: An overview of the areas and the devices in this smart home:\n'));
  assert.equal(text.startsWith(CONTEXT_HEAD), true);
  assert.equal(text.split('- names: ').length - 1, entities.length);
  assert.match(text, /- names: Свет на кухне\n  domain: light\n  state: 'on'\n  areas: Kitchen\n  attributes:\n/);
  assert.match(text, /    brightness: '255'\n    brightness_pct: '100'/);
  assert.match(text, /- names: Шторы\n  domain: cover\n  state: open\n  areas: Kitchen\n  attributes:\n/);
  assert.match(text, /    current_position: '40'\n    device_class: curtain/);
  assert.match(text, /- names: Температура\n  domain: sensor\n  state: '22'\n  areas: Kitchen\n  attributes:\n/);
});

test('GetLiveContext filters entities by name, area and domain', async () => {
  const all = await callTool(READ_TOOL, {});
  assert.equal(all.isError, false);
  const allResult = JSON.parse(all.text) as { result: string; success?: boolean };
  assert.ok(allResult.result.startsWith(CONTEXT_HEAD));
  assert.match(allResult.result, /- names: Свет на кухне/);
  assert.match(allResult.result, /- names: Жалюзи/);
  assert.match(allResult.result, /- names: Температура/);

  const byName = JSON.parse((await callTool(READ_TOOL, { name: 'свет на кухне' })).text) as { result: string };
  assert.match(byName.result, /- names: Свет на кухне/);
  assert.doesNotMatch(byName.result, /Бра/);
  assert.doesNotMatch(byName.result, /Розетка/);

  const byArea = JSON.parse((await callTool(READ_TOOL, { area: 'kitchen' })).text) as { result: string };
  assert.match(byArea.result, /- names: Свет на кухне/);
  assert.match(byArea.result, /- names: Шторы/);
  assert.match(byArea.result, /- names: Бра/);
  assert.doesNotMatch(byArea.result, /Жалюзи/);
  assert.doesNotMatch(byArea.result, /Спальня свет/);

  const byDomain = JSON.parse((await callTool(READ_TOOL, { domain: ['switch'] })).text) as { result: string };
  assert.match(byDomain.result, /- names: Розетка/);
  assert.match(byDomain.result, /- names: Розетка спальни/);
  assert.doesNotMatch(byDomain.result, /- names: Свет на кухне/);

  const combined = JSON.parse((await callTool(READ_TOOL, { area: 'Bedroom', domain: ['light'] })).text) as { result: string };
  assert.match(combined.result, /- names: Спальня свет/);
  assert.doesNotMatch(combined.result, /Жалюзи/);
  assert.doesNotMatch(combined.result, /Розетка спальни/);

  const missing = await callTool(READ_TOOL, { name: 'Нет такого' });
  assert.equal(missing.isError, false);
  assert.deepEqual(JSON.parse(missing.text), { success: false, error: 'No entities matched' });
});

test('intent HassTurnOn/HassTurnOff executes boolean and numeric writes', async () => {
  const context = createDeps();

  const lightOn = await callTool('intent__HassTurnOn', { name: 'Свет на кухне' }, context);
  assert.equal(lightOn.isError, false);
  assert.deepEqual(JSON.parse(lightOn.text), {
    speech: {},
    response_type: 'action_done',
    data: { success: [{ name: 'Свет на кухне', type: 'entity', id: 'light.dev_1_light_kitchen' }], failed: [] },
  });

  await callTool('intent__HassTurnOff', { name: 'Свет на кухне' }, context);
  await callTool('intent__HassTurnOn', { name: 'Розетка' }, context);
  await callTool('intent__HassTurnOff', { name: 'Розетка' }, context);
  await callTool('intent__HassTurnOn', { name: 'Бра' }, context);
  await callTool('intent__HassTurnOff', { name: 'Бра' }, context);

  assert.deepEqual(context.calls, [
    { deviceId: 'dev-1', entityKey: 'light.kitchen', value: true },
    { deviceId: 'dev-1', entityKey: 'light.kitchen', value: false },
    { deviceId: 'dev-1', entityKey: 'switch.socket', value: true },
    { deviceId: 'dev-1', entityKey: 'switch.socket', value: false },
    // Бра ranges 10..110: 100% is the maximum, off is 0.
    { deviceId: 'dev-1', entityKey: 'light.dimmer', value: 110 },
    { deviceId: 'dev-1', entityKey: 'light.dimmer', value: 0 },
  ]);
});

test('light__HassLightSet scales brightness percentage into the entity min/max/step', async () => {
  const context = createDeps();

  const dimmer = await callTool('light__HassLightSet', { name: 'Бра', brightness: 50 }, context);
  assert.equal(dimmer.isError, false);
  const range = await callTool('light__HassLightSet', { name: 'Ночник', brightness: 50 }, context);
  assert.equal(range.isError, false);
  const full = await callTool('light__HassLightSet', { name: 'Бра', brightness: 100 }, context);
  assert.equal(full.isError, false);
  const zero = await callTool('light__HassLightSet', { name: 'Бра', brightness: 0 }, context);
  assert.equal(zero.isError, false);
  const boolOn = await callTool('light__HassLightSet', { name: 'Свет на кухне', brightness: 40 }, context);
  assert.equal(boolOn.isError, false);
  const boolOff = await callTool('light__HassLightSet', { name: 'Свет на кухне', brightness: 0 }, context);
  assert.equal(boolOff.isError, false);

  assert.deepEqual(context.calls, [
    // 50% of 10..110 is 60, which is on the 5 step grid.
    { deviceId: 'dev-1', entityKey: 'light.dimmer', value: 60 },
    // 50% of 0..255 is 127.5 and snaps to 128.
    { deviceId: 'dev-1', entityKey: 'light.range', value: 128 },
    { deviceId: 'dev-1', entityKey: 'light.dimmer', value: 110 },
    { deviceId: 'dev-1', entityKey: 'light.dimmer', value: 0 },
    { deviceId: 'dev-1', entityKey: 'light.kitchen', value: true },
    { deviceId: 'dev-1', entityKey: 'light.kitchen', value: false },
  ]);

  const color = await callTool('light__HassLightSet', { name: 'Бра', color: '255;0;0' }, context);
  assert.equal(color.isError, true);
  assert.match(color.text, /color is not supported/);

  const temperature = await callTool('light__HassLightSet', { name: 'Бра', temperature: 3000 }, context);
  assert.equal(temperature.isError, true);
  assert.match(temperature.text, /temperature is not supported/);

  const combined = await callTool('light__HassLightSet', { name: 'Бра', color: '255;0;0', temperature: 3000 }, context);
  assert.equal(combined.isError, true);
  assert.match(combined.text, /color and temperature cannot be combined/);

  const outOfRange = await callTool('light__HassLightSet', { name: 'Бра', brightness: 101 }, context);
  assert.equal(outOfRange.isError, true);
  assert.match(outOfRange.text, /brightness: a number 0\.\.100 is expected/);
});

test('intent__HassSetPosition moves covers and valves and HassStopMoving reports an error', async () => {
  const context = createDeps();

  const positioned = await callTool('intent__HassSetPosition', { name: 'Шторы', position: 33 }, context);
  assert.equal(positioned.isError, false);
  assert.deepEqual(context.calls, [
    { deviceId: 'dev-1', entityKey: 'cover.position', value: 35 },
  ]);

  // Windows with enum-only covers use open/close values.
  const curtainOpen = await callTool('intent__HassSetPosition', { name: 'Жалюзи', position: 50 }, context);
  assert.equal(curtainOpen.isError, false);
  const curtainClose = await callTool('intent__HassSetPosition', { name: 'Жалюзи', position: 0 }, context);
  assert.equal(curtainClose.isError, false);

  const valveOpen = await callTool('intent__HassSetPosition', { name: 'Клапан', position: 25 }, context);
  assert.equal(valveOpen.isError, false);
  const valveClose = await callTool('intent__HassSetPosition', { name: 'Клапан', position: 0 }, context);
  assert.equal(valveClose.isError, false);

  assert.deepEqual(context.calls.slice(1), [
    { deviceId: 'dev-2', entityKey: 'cover.bed', value: 'open' },
    { deviceId: 'dev-2', entityKey: 'cover.bed', value: 'close' },
    { deviceId: 'dev-1', entityKey: 'valve', value: 'open' },
    { deviceId: 'dev-1', entityKey: 'valve', value: 'close' },
  ]);

  const callsBeforeStop = context.calls.length;
  const stop = await callTool('intent__HassStopMoving', { name: 'Шторы' }, context);
  assert.equal(stop.isError, true);
  assert.match(stop.text, /stopping movement is not supported/);
  const stopValve = await callTool('intent__HassStopMoving', { name: 'Клапан' }, context);
  assert.equal(stopValve.isError, true);
  assert.match(stopValve.text, /stopping movement is not supported/);
  const stopLight = await callTool('intent__HassStopMoving', { name: 'Свет на кухне' }, context);
  assert.equal(stopLight.isError, true);
  assert.match(stopLight.text, /HassStopMoving does not apply to Свет на кухне/);
  assert.equal(context.calls.length, callsBeforeStop);

  const invalidPosition = await callTool('intent__HassSetPosition', { name: 'Шторы', position: 150 }, context);
  assert.equal(invalidPosition.isError, true);
  assert.match(invalidPosition.text, /position: a number 0\.\.100 is expected/);
});

test('reports inapplicable and unknown tools as isError', async () => {
  const context = createDeps();

  const mismatched = await callTool('light__HassLightSet', { name: 'Розетка', brightness: 50 }, context);
  assert.equal(mismatched.isError, true);
  assert.match(mismatched.text, /HassLightSet does not apply to Розетка/);

  const positionOnLight = await callTool('intent__HassSetPosition', { name: 'Свет на кухне', position: 10 }, context);
  assert.equal(positionOnLight.isError, true);
  assert.match(positionOnLight.text, /HassSetPosition does not apply/);

  const vacuumOnLight = await callTool('vacuum__HassVacuumStart', { name: 'Свет на кухне' }, context);
  assert.equal(vacuumOnLight.isError, true);
  assert.match(vacuumOnLight.text, /HassVacuumStart does not apply/);

  const missingTarget = await callTool('intent__HassTurnOn', { name: 'Нет такого' }, context);
  assert.equal(missingTarget.isError, true);
  assert.match(missingTarget.text, /no device matches/);

  const unknownTool = await callTool('foo__Bar', { name: 'Розетка' }, context);
  assert.equal(unknownTool.isError, true);
  assert.match(unknownTool.text, /unknown tool foo__Bar/);

  assert.equal(context.calls.length, 0);

  const badArguments = await rpc({
    id: 1,
    method: 'tools/call',
    params: { name: 'intent__HassTurnOn', arguments: [] },
  }, context);
  assert.equal(
    (badArguments.body as { result: { isError: boolean } }).result.isError,
    true,
  );
});

test('treats only settled successful action results as success', async () => {
  const context = createDeps();

  // Default fake is accepted with pending: false.
  const accepted = await callTool('intent__HassTurnOn', { name: 'Розетка' }, context);
  assert.equal(accepted.isError, false);
  assert.match(accepted.text, /action_done/);

  context.setResult({ status: 'confirmed', pending: false });
  const confirmed = await callTool('intent__HassTurnOff', { name: 'Розетка' }, context);
  assert.equal(confirmed.isError, false);
  assert.match(confirmed.text, /action_done/);

  context.setResult({ status: 'accepted', pending: true });
  const pending = await callTool('intent__HassTurnOn', { name: 'Розетка' }, context);
  assert.equal(pending.isError, true);
  assert.match(pending.text, /Розетка: device is offline, command queued/);

  context.setResult({ status: 'timeout', pending: false, errorMessage: 'No reply from device' });
  const timeoutWithMessage = await callTool('intent__HassTurnOn', { name: 'Розетка' }, context);
  assert.equal(timeoutWithMessage.isError, true);
  assert.match(timeoutWithMessage.text, /Розетка: No reply from device/);

  context.setResult({ status: 'timeout', pending: false });
  const timeoutDefault = await callTool('intent__HassTurnOn', { name: 'Розетка' }, context);
  assert.equal(timeoutDefault.isError, true);
  assert.match(timeoutDefault.text, /Розетка: Device did not confirm the command in time/);

  context.setResult({ status: 'failed', pending: false, errorMessage: 'Device offline' });
  const failed = await callTool('intent__HassTurnOn', { name: 'Розетка' }, context);
  assert.equal(failed.isError, true);
  assert.match(failed.text, /Розетка: Device offline/);

  context.setResult({ status: 'failed', pending: false });
  const failedDefault = await callTool('intent__HassTurnOn', { name: 'Розетка' }, context);
  assert.equal(failedDefault.isError, true);
  assert.match(failedDefault.text, /Розетка: Action failed/);

  assert.equal(context.calls.length, 7);
});
