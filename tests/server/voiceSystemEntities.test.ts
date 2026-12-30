import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { test } from 'node:test';

import { ObjectRegistry } from '@core/application/objectRegistry.ts';
import { createVoiceLabRouter } from '@server/modules/voice/labRoutes.ts';
import type { IMcpDeps } from '@server/modules/voice/mcp.ts';
import type { ILlmMessage, IVoiceProviders, TVoiceProvidersFactory } from '@server/modules/voice/providers.ts';
import { createVoiceCatalog } from '@server/modules/voice/service.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';
import {
  buildSystemEntities,
  type ISystemEntityInfo,
} from '@server/modules/voice/systemEntities.ts';
import type { TStoreModelFactory } from '@shared/stores/types.ts';

const fixedInfo = (overrides: Partial<ISystemEntityInfo> = {}): ISystemEntityInfo => ({
  cpuTempC: 61.2,
  cpuLoadPercent: 8.1,
  memoryPercent: 37.4,
  memoryTotalMb: 8_192,
  memoryUsedMb: 3_064,
  memoryFreeMb: 5_128,
  hubUptimeSeconds: 4_320,
  now: new Date('2026-12-29T09:15:30.000Z'),
  devicesCount: 2,
  entitiesCount: 5,
  platform: 'linux',
  hostname: 'test-hub',
  appVersion: '2.0.3',
  ...overrides,
});

test('buildSystemEntities creates read-only hub sensors with units and counters', () => {
  const entities = buildSystemEntities(fixedInfo());

  assert.equal(entities.length, 6);
  for (const entity of entities) {
    assert.equal(entity.domain, 'sensor');
    assert.equal(entity.area, 'Хаб');
    assert.equal(entity.deviceId, 'hub-system');
    assert.equal(entity.objectId, 'hub-system');
    assert.ok(entity.id.startsWith('sensor.hub_'));
    assert.ok(entity.sourceKey.startsWith('hub.'));
    assert.equal(entity.write, undefined);
    assert.equal(entity.position, undefined);
  }

  const cpuTemp = entities.find(entity => entity.id === 'sensor.hub_cpu_temp');
  assert.ok(cpuTemp);
  assert.equal(cpuTemp.name, 'Температура CPU');
  assert.equal(cpuTemp.state, '61.2');
  assert.deepEqual(cpuTemp.attributes, {
    unit_of_measurement: '°C',
    device_class: 'temperature',
  });

  const cpuLoad = entities.find(entity => entity.id === 'sensor.hub_cpu_load');
  assert.ok(cpuLoad);
  assert.equal(cpuLoad.name, 'Загрузка CPU');
  assert.equal(cpuLoad.state, '8.1');
  assert.deepEqual(cpuLoad.attributes, { unit_of_measurement: '%' });

  const memory = entities.find(entity => entity.id === 'sensor.hub_memory_used');
  assert.ok(memory);
  assert.equal(memory.name, 'Использовано памяти');
  assert.equal(memory.state, '37.4');
  assert.deepEqual(memory.attributes, {
    unit_of_measurement: '%',
    memory_total_mb: 8_192,
    memory_used_mb: 3_064,
    memory_free_mb: 5_128,
  });

  const uptime = entities.find(entity => entity.id === 'sensor.hub_uptime');
  assert.ok(uptime);
  assert.equal(uptime.name, 'Время работы хаба');
  assert.equal(uptime.state, '1 ч 12 мин');
  assert.deepEqual(uptime.attributes, { uptime_seconds: 4_320 });

  const time = entities.find(entity => entity.id === 'sensor.hub_time');
  assert.ok(time);
  assert.equal(time.name, 'Текущее время');
  assert.ok(time.state.includes('2026'));
  assert.deepEqual(time.attributes, { iso: '2026-12-29T09:15:30.000Z' });

  const summary = entities.find(entity => entity.id === 'sensor.hub_summary');
  assert.ok(summary);
  assert.equal(summary.name, 'Сводка хаба');
  assert.equal(summary.state, 'Устройств: 2, сущностей: 5');
  assert.deepEqual(summary.attributes, {
    devices_count: 2,
    entities_count: 5,
    platform: 'linux',
    hostname: 'test-hub',
    app_version: '2.0.3',
  });
});

test('buildSystemEntities omits CPU temperature when it is unavailable', () => {
  const entities = buildSystemEntities(fixedInfo({
    cpuTempC: undefined,
    hubUptimeSeconds: 162,
    appVersion: undefined,
  }));

  assert.equal(entities.length, 5);
  assert.equal(entities.some(entity => entity.id === 'sensor.hub_cpu_temp'), false);
  assert.equal(entities.find(entity => entity.id === 'sensor.hub_uptime')?.state, '2 мин');
  assert.equal(
    'app_version' in (entities.find(entity => entity.id === 'sensor.hub_summary')?.attributes ?? {}),
    false,
  );
});

test('createVoiceCatalog returns system entities even when the hub has no devices', async () => {
  const objects = new ObjectRegistry();
  const storeModel = (() => ({
    getAll: async () => [],
  })) as unknown as TStoreModelFactory;

  const entities = await createVoiceCatalog({ objects, storeModel })();

  assert.ok(entities.length > 0);
  assert.ok(entities.some(entity => entity.deviceId === 'hub-system'));
  const summary = entities.find(entity => entity.id === 'sensor.hub_summary');
  assert.ok(summary);
  assert.equal(summary.state, 'Устройств: 0, сущностей: 0');
  assert.equal(entities[0]?.deviceId, 'hub-system');
});

test('voice lab LLM chat adds hub entities to the system prompt without enabling tools', async () => {
  const settings = createVoiceSettings();
  settings.save({
    llm: { provider: 'ollama', url: 'http://llm', model: 'qwen' },
  });
  const calls: Array<{ messages: ILlmMessage[]; tools: unknown[] }> = [];
  const providers: TVoiceProvidersFactory = () => ({
    asr: { transcribe: async () => '' },
    tts: { synthesize: async () => ({ pcm: Buffer.alloc(0), sampleRate: 22_050 }) },
    llm: {
      chat: async (messages, tools) => {
        calls.push({ messages, tools });
        return { content: 'ответ', toolCalls: [] };
      },
    },
    health: async () => ({ asr: { ok: true }, tts: { ok: true }, llm: { ok: true } }),
  } satisfies IVoiceProviders);
  const deps: IMcpDeps = {
    loadEntities: async () => buildSystemEntities(fixedInfo()),
    execute: async () => ({ status: 'accepted', pending: false }),
  };
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice/lab', createVoiceLabRouter({ settings, providers, deps }));
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  const url = `http://127.0.0.1:${address.port}/api/v1/voice/lab/llm/chat`;
  const post = (body: unknown) => fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  try {
    const withPrompt = await post({
      messages: [{ role: 'user', content: 'Какая загрузка CPU?' }],
      llm: { systemPrompt: 'Ты ассистент.' },
    });
    assert.equal(withPrompt.status, 200);
    assert.equal(calls.length, 1);
    const systemWithPrompt = calls[0]?.messages[0];
    assert.equal(systemWithPrompt?.role, 'system');
    const contentWithPrompt = systemWithPrompt?.content ?? '';
    assert.ok(contentWithPrompt.startsWith('Ты ассистент.\n\n'));
    assert.ok(contentWithPrompt.includes('Устройства (имя | зона):\n- Температура CPU | Хаб'));
    assert.ok(contentWithPrompt.includes('- Загрузка CPU | Хаб'));
    assert.ok(contentWithPrompt.includes('Актуальные показания датчиков: '));
    assert.ok(contentWithPrompt.includes('Загрузка CPU=8.1 %'));
    assert.deepEqual(calls[0]?.tools, []);

    const withoutPrompt = await post({
      messages: [{ role: 'user', content: 'Сколько времени работает хаб?' }],
      llm: { systemPrompt: '' },
    });
    assert.equal(withoutPrompt.status, 200);
    assert.equal(calls.length, 2);
    const systemWithoutPrompt = calls[1]?.messages[0];
    assert.equal(systemWithoutPrompt?.role, 'system');
    const contentWithoutPrompt = systemWithoutPrompt?.content ?? '';
    assert.ok(contentWithoutPrompt.startsWith('Устройства (имя | зона):'));
    assert.ok(contentWithoutPrompt.includes('Время работы хаба=1 ч 12 мин'));
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => (error ? reject(error) : resolve()));
    });
  }
});
