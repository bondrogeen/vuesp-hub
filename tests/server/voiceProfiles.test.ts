import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { test } from 'node:test';

import {
  DEFAULT_VOICE_SETTINGS,
  normalizeVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import {
  parseVoiceHello,
  type IVoiceHelloMessage,
} from '@root/shared/voiceProtocol.ts';
import {
  mergeVoiceSettings,
  normalizeVoiceProfileInput,
  validateProfileOverrides,
  voiceEndpointId,
  type IVoiceActiveSession,
} from '@root/shared/voiceProfiles.ts';
import { createVoiceProfilesRouter } from '@server/modules/voice/profileRoutes.ts';
import {
  VoiceProfileError,
  createVoiceProfilesStore,
  type IVoiceProfilesStore,
} from '@server/modules/voice/profilesStore.ts';
import { createVoiceSessionRegistry } from '@server/modules/voice/sessionRegistry.ts';
import { createVoiceSettings } from '@server/modules/voice/settings.ts';
import { createJsonSettingsStore } from '@server/shared/stores/jsonStore.ts';

const hello = (overrides: {
  deviceId?: string;
  deviceKind?: IVoiceHelloMessage['deviceKind'];
  model?: string;
  name?: string;
  firmware?: string;
  localTts?: boolean;
  sampleRates?: number[];
} = {}): IVoiceHelloMessage => ({
  type: 'hello',
  protocol: 2,
  deviceId: overrides.deviceId ?? 'device-1',
  deviceKind: overrides.deviceKind ?? 'web',
  model: overrides.model ?? 'vuesp-hub-web',
  ...(overrides.name !== undefined ? { name: overrides.name } : {}),
  ...(overrides.firmware !== undefined ? { firmware: overrides.firmware } : {}),
  capabilities: {
    audio: {
      input: { format: 'pcm16', sampleRate: 16_000 },
      output: { format: 'pcm16', sampleRates: overrides.sampleRates ?? [16_000] },
    },
    tts: { local: overrides.localTts ?? false },
  },
});

test('parseVoiceHello accepts valid hello and normalizes capabilities', () => {
  const base = hello({ sampleRates: [24_000, 16_000, 24_000] });
  const parsed = parseVoiceHello({
    ...base,
    unknownTopLevel: true,
    capabilities: {
      ...base.capabilities,
      unknownCapability: true,
      tts: { local: true, engines: ['piper', 'piper'], extra: 1 },
      wakeWord: { local: true, phrases: ['Эй Вуэсп'] },
      display: { text: true },
      transport: 'web',
    },
  });
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(parsed.hello.capabilities.audio.output.sampleRates, [16_000, 24_000]);
  assert.deepEqual(parsed.hello.capabilities.tts, { local: true, engines: ['piper'] });
  assert.deepEqual(parsed.hello.capabilities.wakeWord, { local: true, phrases: ['Эй Вуэсп'] });
  assert.equal(parsed.hello.capabilities.display?.text, true);
  assert.equal(parsed.hello.capabilities.transport, 'web');
});

test('parseVoiceHello rejects invalid protocol fields', () => {
  const base = hello();
  const invalid: unknown[] = [
    null,
    [],
    { ...base, type: 'activate' },
    { ...base, protocol: 1 },
    { ...base, deviceId: '' },
    { ...base, deviceId: 'bad id!' },
    { ...base, deviceId: 'x'.repeat(129) },
    { ...base, deviceKind: 'unknown' },
    { ...base, model: '' },
    { ...base, model: 'm'.repeat(129) },
    { ...base, name: 42 },
    { ...base, firmware: '' },
    { ...base, capabilities: null },
    { ...base, capabilities: { ...base.capabilities, audio: { input: { format: 'mp3', sampleRate: 16_000 }, output: base.capabilities.audio.output } } },
    { ...base, capabilities: { ...base.capabilities, audio: { input: { format: 'pcm16', sampleRate: 4000 }, output: base.capabilities.audio.output } } },
    { ...base, capabilities: { ...base.capabilities, audio: { input: base.capabilities.audio.input, output: { format: 'pcm16', sampleRates: [] } } } },
    { ...base, capabilities: { ...base.capabilities, audio: { input: base.capabilities.audio.input, output: { format: 'pcm16', sampleRates: [99_000] } } } },
    { ...base, capabilities: { ...base.capabilities, tts: { local: 'yes' } } },
    { ...base, capabilities: { ...base.capabilities, tts: { local: false, engines: [1] } } },
    { ...base, capabilities: { ...base.capabilities, wakeWord: { local: 1 } } },
    { ...base, capabilities: { ...base.capabilities, display: { text: 'yes' } } },
    { ...base, capabilities: { ...base.capabilities, transport: 'http' } },
  ];
  for (const raw of invalid) {
    const parsed = parseVoiceHello(raw);
    assert.equal(parsed.ok, false);
    if (!parsed.ok) assert.ok(parsed.error.length > 0);
  }
});

test('voiceEndpointId avoids double kind prefix and validates ids', () => {
  assert.equal(voiceEndpointId('esp32', 'kitchen-1'), 'esp32:kitchen-1');
  assert.equal(voiceEndpointId('esp32', 'esp32:kitchen-1'), 'esp32:kitchen-1');
  assert.equal(voiceEndpointId('esp32', 'ESP32:ABC'), 'esp32:ABC');
  assert.equal(voiceEndpointId('web', 'web:uuid-1'), 'web:uuid-1');
  assert.equal(voiceEndpointId('android', 'android:phone-1'), 'android:phone-1');

  assert.throws(() => voiceEndpointId('esp32', ''), /deviceId/);
  assert.throws(() => voiceEndpointId('esp32', 'esp32:'), /deviceId/);
  assert.throws(() => voiceEndpointId('esp32', 'bad id!'), /endpointId/);
  assert.throws(() => voiceEndpointId('esp32', 'x'.repeat(200)), /endpointId/);
});

test('mergeVoiceSettings applies overrides and apiKey/provider rules', () => {
  const defaults = normalizeVoiceSettings({
    asr: { apiKey: 'default-asr' },
    tts: { apiKey: 'default-tts' },
    llm: { apiKey: 'default-llm' },
  });

  assert.equal(mergeVoiceSettings(defaults, {}).asr.apiKey, 'default-asr');

  const asrProviderChanged = mergeVoiceSettings(defaults, {
    asr: { provider: 'openai', url: 'https://api.example/v1' },
  });
  assert.equal(asrProviderChanged.asr.provider, 'openai');
  assert.equal(asrProviderChanged.asr.apiKey, '');
  assert.equal(asrProviderChanged.tts.apiKey, 'default-tts');

  const asrNewKey = mergeVoiceSettings(defaults, {
    asr: { provider: 'openai', apiKey: 'new-key' },
  });
  assert.equal(asrNewKey.asr.apiKey, 'new-key');

  const asrCleared = mergeVoiceSettings(defaults, { asr: { apiKey: null } as never });
  assert.equal(asrCleared.asr.apiKey, '');
  assert.equal(asrCleared.asr.provider, 'sherpa');

  const asrEmptyKeeps = mergeVoiceSettings(defaults, { asr: { apiKey: '' } });
  assert.equal(asrEmptyKeeps.asr.apiKey, 'default-asr');

  const ttsOverride = mergeVoiceSettings(defaults, {
    tts: { provider: 'gigaedge', model: 'gigaedge-ru', voice: 'ru-giga-f01', sampleRate: 24_000, output: 'client' },
  });
  assert.equal(ttsOverride.tts.provider, 'gigaedge');
  assert.equal(ttsOverride.tts.output, 'client');
  assert.equal(ttsOverride.tts.apiKey, '');

  const partial = mergeVoiceSettings(defaults, { vad: { silenceMs: 500 }, historyTurns: 3 });
  assert.equal(partial.vad.silenceMs, 500);
  assert.equal(partial.vad.maxUtteranceMs, defaults.vad.maxUtteranceMs);
  assert.equal(partial.historyTurns, 3);
});

test('profile validation rejects unknown keys, bad types and invalid merged settings', () => {
  assert.equal(validateProfileOverrides({}, DEFAULT_VOICE_SETTINGS), undefined);
  assert.match(validateProfileOverrides({ unknown: 1 }, DEFAULT_VOICE_SETTINGS) ?? '', /not supported/);
  assert.match(validateProfileOverrides({ asr: { provider: 'bad' } }, DEFAULT_VOICE_SETTINGS) ?? '', /provider/);
  assert.match(validateProfileOverrides({ asr: { unknown: 1 } }, DEFAULT_VOICE_SETTINGS) ?? '', /not supported/);
  assert.match(validateProfileOverrides({ tts: { output: 'loud' } }, DEFAULT_VOICE_SETTINGS) ?? '', /output/);
  assert.match(validateProfileOverrides({ tts: { sampleRate: 1000 } }, DEFAULT_VOICE_SETTINGS) ?? '', /sampleRate/);
  assert.match(validateProfileOverrides({ llm: { topP: 2 } }, DEFAULT_VOICE_SETTINGS) ?? '', /topP/);
  assert.match(validateProfileOverrides({ llm: { extraHeaders: '{bad' } }, DEFAULT_VOICE_SETTINGS) ?? '', /extraHeaders/);
  assert.match(validateProfileOverrides({ vad: { silenceMs: 1 } }, DEFAULT_VOICE_SETTINGS) ?? '', /silenceMs/);
  assert.match(validateProfileOverrides({ historyTurns: 99 }, DEFAULT_VOICE_SETTINGS) ?? '', /historyTurns/);

  const invalid = normalizeVoiceProfileInput({ name: '', overrides: {} });
  assert.equal(invalid.ok, false);
  const valid = normalizeVoiceProfileInput({ name: ' Дом ', overrides: { tts: { output: 'client' } } });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.profile.name, 'Дом');
    assert.deepEqual(valid.profile.overrides, { tts: { output: 'client' } });
  }
});

test('profiles store persists profiles/endpoints and enforces referential integrity', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vuesp-voice-profiles-'));
  const file = path.join(root, 'voice-profiles.json');
  const backend = createJsonSettingsStore(file);
  const settings = normalizeVoiceSettings({ tts: { output: 'hub' } });
  const store = createVoiceProfilesStore({ store: backend, defaultSettings: () => settings });
  try {
    const profile = store.createProfile({
      name: 'Home Voice',
      overrides: { tts: { output: 'client', voice: 'irina' } },
    });
    assert.equal(profile.id, 'home-voice');
    assert.equal(store.createProfile({ name: 'Home Voice' }).id, 'home-voice-2');
    assert.equal(store.listProfiles().length, 2);

    const updated = store.updateProfile(profile.id, { name: 'Home Voice 2', overrides: { tts: { output: 'client', voice: 'irina' }, vad: { silenceMs: 700 } } });
    assert.equal(updated.name, 'Home Voice 2');
    assert.equal(updated.overrides.vad?.silenceMs, 700);

    const first = store.upsertEndpoint(hello({ deviceId: 'esp-1', deviceKind: 'esp32', model: 'vuesp-esp32', name: 'Kitchen' }));
    assert.equal(first.id, 'esp32:esp-1');
    assert.equal(first.profileId, null);
    assert.equal(first.name, 'Kitchen');

    const prefixed = store.upsertEndpoint(hello({
      deviceId: 'esp32:kitchen-1',
      deviceKind: 'esp32',
      model: 'vuesp-esp32',
      name: 'Kitchen 1',
    }));
    assert.equal(prefixed.id, 'esp32:kitchen-1');
    assert.equal(prefixed.deviceId, 'esp32:kitchen-1');

    const raw = store.upsertEndpoint(hello({
      deviceId: 'raw-id',
      deviceKind: 'esp32',
      model: 'vuesp-esp32',
      name: 'Raw',
    }));
    assert.equal(raw.id, 'esp32:raw-id');

    const reassign = store.updateEndpoint(first.id, { profileId: profile.id });
    assert.equal(reassign.profileId, profile.id);

    const second = store.upsertEndpoint(hello({
      deviceId: 'esp-1',
      deviceKind: 'esp32',
      model: 'vuesp-esp32-v2',
      name: 'Kitchen v2',
      firmware: '2.0',
      sampleRates: [24_000, 16_000],
    }));
    assert.equal(second.firstSeenAt, first.firstSeenAt);
    assert.equal(second.profileId, profile.id);
    assert.equal(second.model, 'vuesp-esp32-v2');
    assert.equal(second.name, 'Kitchen v2');
    assert.equal(second.firmware, '2.0');
    assert.deepEqual(second.capabilities.audio.output.sampleRates, [16_000, 24_000]);

    assert.throws(
      () => store.deleteProfile(profile.id),
      (error: unknown) => error instanceof VoiceProfileError && error.status === 409 && error.code === 'PROFILE_IN_USE',
    );

    const resolved = store.resolveSettings(second, settings);
    assert.equal(resolved.tts.output, 'client');
    assert.equal(resolved.tts.voice, 'irina');
    assert.equal(store.resolveSettings(null, settings).tts.output, 'hub');

    const other = store.createProfile({ name: 'Other' });
    const assigned = store.assignProfile({ profileId: other.id, deviceKind: 'esp32', model: 'vuesp-esp32-v2' });
    assert.equal(assigned.updated, 1);
    assert.equal(assigned.endpoints[0]?.profileId, other.id);

    const reset = store.assignProfile({ profileId: null, endpointIds: [first.id] });
    assert.equal(reset.updated, 1);
    assert.equal(store.getEndpoint(first.id)?.profileId, null);

    store.deleteProfile(profile.id);
    store.deleteEndpoint(first.id);
    assert.equal(store.getEndpoint(first.id), undefined);

    const reopened = createVoiceProfilesStore({ store: createJsonSettingsStore(file), defaultSettings: () => settings });
    assert.equal(reopened.listProfiles().length, 2);
    assert.equal(statSync(file).mode & 0o777, 0o600);

    assert.throws(
      () => store.updateEndpoint('missing', { profileId: null }),
      (error: unknown) => error instanceof VoiceProfileError && error.status === 404,
    );
    assert.throws(
      () => store.updateEndpoint(second.id, { profileId: 'missing-profile' }),
      (error: unknown) => error instanceof VoiceProfileError && error.status === 404,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const startProfilesApi = async (onReload?: () => void) => {
  const settingsFacade = createVoiceSettings();
  const store: IVoiceProfilesStore = createVoiceProfilesStore({
    defaultSettings: () => settingsFacade.get(),
  });
  const sessions = createVoiceSessionRegistry();
  const app = express();
  app.use(express.json());
  app.use('/api/v1/voice', createVoiceProfilesRouter({
    store,
    sessions,
    settings: settingsFacade,
    ...(onReload ? { onReload } : {}),
  }));
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    response.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  });
  const server = createServer(app);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server failed to bind');
  return {
    url: `http://127.0.0.1:${address.port}/api/v1/voice`,
    store,
    sessions,
    close: () => new Promise<void>((resolve, reject) => {
      server.closeAllConnections?.();
      server.close(error => (error ? reject(error) : resolve()));
    }),
  };
};

test('profiles API notifies onReload after profile and endpoint mutations', async () => {
  let reloadCalls = 0;
  const api = await startProfilesApi(() => {
    reloadCalls += 1;
  });
  try {
    const endpoint = api.store.upsertEndpoint(hello({
      deviceId: 'reload-1',
      deviceKind: 'web',
      model: 'vuesp-hub-web',
      name: 'Reload Web',
    }));

    const listResponse = await fetch(`${api.url}/profiles`);
    assert.equal(listResponse.status, 200);
    assert.equal(reloadCalls, 0);

    const invalidProfile = await fetch(`${api.url}/profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '' }),
    });
    assert.equal(invalidProfile.status, 400);
    assert.equal(reloadCalls, 0);

    const createdResponse = await fetch(`${api.url}/profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Reload Profile', overrides: { tts: { voice: 'v1' } } }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json() as { profile: { id: string } };
    assert.equal(reloadCalls, 1);

    const updateResponse = await fetch(`${api.url}/profiles/${created.profile.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Reload Profile 2' }),
    });
    assert.equal(updateResponse.status, 200);
    assert.equal(reloadCalls, 2);

    const assignResponse = await fetch(`${api.url}/endpoints/${encodeURIComponent(endpoint.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: created.profile.id }),
    });
    assert.equal(assignResponse.status, 200);
    assert.equal(reloadCalls, 3);

    const bulkResponse = await fetch(`${api.url}/endpoints/assign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: null, endpointIds: [endpoint.id] }),
    });
    assert.equal(bulkResponse.status, 200);
    assert.equal(reloadCalls, 4);

    const renameResponse = await fetch(`${api.url}/endpoints/${encodeURIComponent(endpoint.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Reload Renamed' }),
    });
    assert.equal(renameResponse.status, 200);
    assert.equal(reloadCalls, 5);

    const deleteEndpoint = await fetch(`${api.url}/endpoints/${encodeURIComponent(endpoint.id)}`, {
      method: 'DELETE',
    });
    assert.equal(deleteEndpoint.status, 200);
    assert.equal(reloadCalls, 6);

    const deleteProfile = await fetch(`${api.url}/profiles/${created.profile.id}`, {
      method: 'DELETE',
    });
    assert.equal(deleteProfile.status, 200);
    assert.equal(reloadCalls, 7);

    const missingProfile = await fetch(`${api.url}/profiles/nope`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Nope' }),
    });
    assert.equal(missingProfile.status, 404);
    assert.equal(reloadCalls, 7);
  } finally {
    await api.close();
  }
});

test('profiles API manages profiles, endpoints, bulk assignment and active sessions', async () => {
  const api = await startProfilesApi();
  try {
    const endpoint = api.store.upsertEndpoint(hello({ deviceId: 'api-1', deviceKind: 'web', model: 'vuesp-hub-web', name: 'Web 1' }));
    const secondEndpoint = api.store.upsertEndpoint(hello({ deviceId: 'api-2', deviceKind: 'esp32', model: 'vuesp-esp32', name: 'ESP' }));

    const createdResponse = await fetch(`${api.url}/profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Kitchen', overrides: { tts: { output: 'none' } } }),
    });
    assert.equal(createdResponse.status, 201);
    const created = await createdResponse.json() as { profile: { id: string; name: string; overrides: { tts?: { output?: string } } } };
    assert.equal(created.profile.name, 'Kitchen');
    assert.equal(created.profile.overrides.tts?.output, 'none');

    const listResponse = await fetch(`${api.url}/profiles`);
    assert.equal(listResponse.status, 200);
    const list = await listResponse.json() as {
      profiles: unknown[];
      endpoints: unknown[];
      activeSessions: unknown[];
      defaultSettings: { tts: { output: string } };
    };
    assert.equal(list.profiles.length, 1);
    assert.equal(list.endpoints.length, 2);
    assert.equal(list.activeSessions.length, 0);
    assert.equal(list.defaultSettings.tts.output, 'hub');

    const updateResponse = await fetch(`${api.url}/profiles/${created.profile.id}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Kitchen 2', overrides: { tts: { output: 'client' }, vad: { silenceMs: 650 } } }),
    });
    assert.equal(updateResponse.status, 200);
    const updated = await updateResponse.json() as { profile: { name: string; overrides: { vad?: { silenceMs?: number } } } };
    assert.equal(updated.profile.name, 'Kitchen 2');
    assert.equal(updated.profile.overrides.vad?.silenceMs, 650);

    const assignResponse = await fetch(`${api.url}/endpoints/${encodeURIComponent(endpoint.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: created.profile.id }),
    });
    assert.equal(assignResponse.status, 200);
    const assignedEndpoint = await assignResponse.json() as { endpoint: { profileId: string } };
    assert.equal(assignedEndpoint.endpoint.profileId, created.profile.id);

    const bulkResponse = await fetch(`${api.url}/endpoints/assign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: created.profile.id, deviceKind: 'esp32', model: 'vuesp-esp32' }),
    });
    assert.equal(bulkResponse.status, 200);
    const bulk = await bulkResponse.json() as { updated: number; endpoints: Array<{ id: string; profileId: string }> };
    assert.equal(bulk.updated, 1);
    assert.equal(bulk.endpoints[0]?.id, secondEndpoint.id);

    const inUseResponse = await fetch(`${api.url}/profiles/${created.profile.id}`, { method: 'DELETE' });
    assert.equal(inUseResponse.status, 409);
    assert.equal((await inUseResponse.json() as { code: string }).code, 'PROFILE_IN_USE');

    const activeSession: IVoiceActiveSession = {
      sessionId: 'session-active',
      endpointId: endpoint.id,
      deviceId: endpoint.deviceId,
      deviceKind: endpoint.deviceKind,
      model: endpoint.model,
      name: endpoint.name,
      profileId: created.profile.id,
      profileName: 'Kitchen 2',
      ttsOutput: 'client',
      connectedAt: new Date().toISOString(),
    };
    api.sessions.add(activeSession, () => undefined);

    const endpointsResponse = await fetch(`${api.url}/endpoints`);
    const endpointsBody = await endpointsResponse.json() as { endpoints: unknown[]; activeSessions: Array<{ sessionId: string }> };
    assert.equal(endpointsBody.activeSessions[0]?.sessionId, 'session-active');

    const deleteActive = await fetch(`${api.url}/endpoints/${encodeURIComponent(endpoint.id)}`, { method: 'DELETE' });
    assert.equal(deleteActive.status, 409);
    assert.equal((await deleteActive.json() as { code: string }).code, 'ENDPOINT_ACTIVE');

    const clearResponse = await fetch(`${api.url}/endpoints/${encodeURIComponent(endpoint.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: null, name: 'Web renamed' }),
    });
    assert.equal(clearResponse.status, 200);
    const cleared = await clearResponse.json() as { endpoint: { profileId: string | null; name: string } };
    assert.equal(cleared.endpoint.profileId, null);
    assert.equal(cleared.endpoint.name, 'Web renamed');

    const resetOther = await fetch(`${api.url}/endpoints/assign`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ profileId: null, endpointIds: [secondEndpoint.id] }),
    });
    assert.equal(resetOther.status, 200);
    assert.equal((await resetOther.json() as { updated: number }).updated, 1);

    const deleteProfile = await fetch(`${api.url}/profiles/${created.profile.id}`, { method: 'DELETE' });
    assert.equal(deleteProfile.status, 200);
    assert.deepEqual(await deleteProfile.json(), { ok: true });

    api.sessions.remove('session-active');
    const deleteEndpoint = await fetch(`${api.url}/endpoints/${encodeURIComponent(endpoint.id)}`, { method: 'DELETE' });
    assert.equal(deleteEndpoint.status, 200);

    const badProfile = await fetch(`${api.url}/profiles`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: '', overrides: {} }),
    });
    assert.equal(badProfile.status, 400);

    const missingProfile = await fetch(`${api.url}/profiles/nope`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Nope' }),
    });
    assert.equal(missingProfile.status, 404);
  } finally {
    await api.close();
  }
});
