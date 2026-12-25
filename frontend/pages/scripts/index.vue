<template>
  <div>
    <div class="mb-6">
      <h1>{{ t('scripts.title') }}</h1>
    </div>

    <ScriptStudioPage :adapter="adapter" :t="translate">
      <template #settings>
        <VCard variant="outline" padding="none">
          <div class="grid gap-4 p-4 md:grid-cols-2">
            <div class="space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
                  {{ t('scriptStudio.access') }}
                </p>
                <VCheckbox :model-value="enabled" @update:model-value="enabled = $event">
                  {{ t('scriptStudio.enabled') }}
                </VCheckbox>
              </div>

              <div class="grid gap-2 sm:grid-cols-2">
                <VCheckbox
                  :model-value="permissions.entities.read"
                  @update:model-value="permissions.entities.read = $event"
                >
                  {{ t('scriptStudio.entitiesRead') }}
                </VCheckbox>
                <VCheckbox
                  :model-value="permissions.entities.write"
                  @update:model-value="permissions.entities.write = $event"
                >
                  {{ t('scriptStudio.entitiesWrite') }}
                </VCheckbox>
                <VCheckbox
                  :model-value="permissions.history.read"
                  @update:model-value="permissions.history.read = $event"
                >
                  {{ t('scriptStudio.historyRead') }}
                </VCheckbox>
                <VCheckbox
                  :model-value="permissions.vars.read"
                  @update:model-value="permissions.vars.read = $event"
                >
                  {{ t('scriptStudio.varsRead') }}
                </VCheckbox>
                <VCheckbox
                  :model-value="permissions.vars.write"
                  @update:model-value="permissions.vars.write = $event"
                >
                  {{ t('scriptStudio.varsWrite') }}
                </VCheckbox>
                <VCheckbox
                  :model-value="permissions.files.read"
                  @update:model-value="permissions.files.read = $event"
                >
                  {{ t('scriptStudio.filesRead') }}
                </VCheckbox>
                <VCheckbox
                  :model-value="permissions.files.write"
                  @update:model-value="permissions.files.write = $event"
                >
                  {{ t('scriptStudio.filesWrite') }}
                </VCheckbox>
              </div>

              <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
                {{ t('scriptStudio.limits') }}
              </p>
              <div class="grid gap-3 sm:grid-cols-3">
                <VTextField
                  v-model="timeoutInput"
                  size="sm"
                  type="number"
                  hide-message
                  :label="t('scriptStudio.timeout')"
                />
                <VTextField
                  v-model="memoryInput"
                  size="sm"
                  type="number"
                  hide-message
                  :label="t('scriptStudio.memory')"
                />
                <VTextField
                  v-model="quotaInput"
                  size="sm"
                  type="number"
                  hide-message
                  :label="t('scriptStudio.quota')"
                />
              </div>
            </div>

            <div class="space-y-3">
              <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
                {{ t('scriptStudio.http') }}
              </p>
              <VCheckbox
                :model-value="permissions.http.enabled"
                @update:model-value="permissions.http.enabled = $event"
              >
                {{ t('scriptStudio.httpEnabled') }}
              </VCheckbox>
              <VTextField
                v-model="httpAllowInput"
                size="sm"
                hide-message
                :label="t('scriptStudio.httpAllow')"
                :placeholder="t('scriptStudio.httpAllowPlaceholder')"
              />
              <div class="flex flex-wrap gap-3">
                <VCheckbox
                  v-for="method in HTTP_METHODS"
                  :key="method"
                  :model-value="permissions.http.methods.includes(method)"
                  @update:model-value="toggleMethod(method, $event)"
                >
                  {{ method }}
                </VCheckbox>
              </div>

              <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
                {{ t('scriptStudio.scriptsCall') }}
              </p>
              <VCheckbox
                :model-value="permissions.scripts.call"
                @update:model-value="permissions.scripts.call = $event"
              >
                {{ t('scriptStudio.scriptsCallEnabled') }}
              </VCheckbox>
              <VTextField
                v-model="scriptsAllowInput"
                size="sm"
                hide-message
                :label="t('scriptStudio.scriptsAllow')"
                :placeholder="t('scriptStudio.scriptsAllowPlaceholder')"
              />
            </div>
          </div>
        </VCard>
      </template>
    </ScriptStudioPage>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  SCRIPT_STATE,
  ScriptStudioPage,
  VCard,
  VCheckbox,
  VTextField,
} from 'vuesp-components/components';
import type {
  IRuntimeMetric,
  IScriptListItem,
  IScriptLog,
  IScriptStudioAdapter,
  IScriptStudioSavePayload,
  ISuggestion,
} from 'vuesp-components/components';
import type { CapabilityManifest, CompileError } from 'vuesp-components/script/core';

import { api } from '@/utils/helpers.ts';
import type { IScriptPermissions, IScriptRecord, IScriptRunResult } from '@/types';

const MAX_SCRIPTS = 50;
const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_MEMORY_MB = 64;
const DEFAULT_QUOTA_MB = 5;
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;

const { t } = useI18n();
const translate = (key: string, params?: Record<string, string | number>): string => String(t(key, params ?? {}));

const records = ref<IScriptRecord[]>([]);
const currentId = ref<number | null>(null);
const code = ref('');
const timeoutMs = ref(DEFAULT_TIMEOUT_MS);
const memoryMb = ref(DEFAULT_MEMORY_MB);
const enabled = ref(true);
const permissions = ref<IScriptPermissions>(createDefaultPermissions());

const logs = ref<IScriptLog[]>([]);
const editorErrors = ref<CompileError[]>([]);
const runErrors = ref<Record<number, string>>({});
const lastRuns = ref<Record<number, string>>({});
const runningName = ref<string | null>(null);

const manifest: CapabilityManifest = {
  vm: 1,
  maxScripts: MAX_SCRIPTS,
  maxCodeBytes: 256_000,
  maxStack: 0,
  vars: { u: 0, i: 0, f: 0, s: 0, a: 0, p: 0, e: 0, c: 0 },
  maxStringLen: 1024,
  maxArrayLen: 1024,
  functions: [
    { id: 1, name: 'getEntity', min: 1, max: 2, ret: 'any' },
    { id: 2, name: 'setEntity', min: 2, max: 2, ret: 'any' },
    { id: 3, name: 'queryHistory', min: 1, max: 2, ret: 'any' },
    { id: 4, name: 'call', min: 1, max: 8, ret: 'any' },
    { id: 5, name: 'log', min: 0, max: 8, ret: 'none' },
    { id: 6, name: 'now', min: 0, max: 0, ret: 'any' },
    { id: 7, name: 'sleep', min: 1, max: 1, ret: 'any' },
  ],
  events: [],
  limits: { instrPerTick: 0, usPerTick: 0, updateBudgetUs: 0 },
};

const deviceSuggestions = computed<ISuggestion[]>(() => [
  {
    label: 'getEntity',
    type: 'func',
    insert: "getEntity('${}')",
    detail: 'getEntity(entity) => value',
    description: t('scriptStudio.suggestions.getEntity'),
  },
  {
    label: 'setEntity',
    type: 'func',
    insert: "setEntity('${}', null)",
    detail: 'setEntity(entity, value)',
    description: t('scriptStudio.suggestions.setEntity'),
  },
  {
    label: 'queryHistory',
    type: 'func',
    insert: "queryHistory('${}', {})",
    detail: 'queryHistory(entity, options)',
    description: t('scriptStudio.suggestions.queryHistory'),
  },
  {
    label: 'log',
    type: 'func',
    insert: 'log(${})',
    detail: 'log(...values)',
    description: t('scriptStudio.suggestions.log'),
  },
  {
    label: 'now',
    type: 'func',
    insert: 'now()',
    detail: 'now() => number',
    description: t('scriptStudio.suggestions.now'),
  },
  {
    label: 'sleep',
    type: 'func',
    insert: 'sleep(${})',
    detail: 'sleep(ms)',
    description: t('scriptStudio.suggestions.sleep'),
  },
  {
    label: 'call',
    type: 'func',
    insert: "call('${}')",
    detail: 'call(name, ...args)',
    description: t('scriptStudio.suggestions.call'),
  },
  {
    label: 'devices',
    type: 'var',
    insert: 'devices',
    detail: 'devices',
    description: t('scriptStudio.suggestions.devices'),
  },
  {
    label: 'entities',
    type: 'var',
    insert: 'entities',
    detail: 'entities',
    description: t('scriptStudio.suggestions.entities'),
  },
  {
    label: 'state',
    type: 'var',
    insert: 'state',
    detail: 'state',
    description: t('scriptStudio.suggestions.state'),
  },
  {
    label: 'vars',
    type: 'var',
    insert: 'vars',
    detail: 'vars',
    description: t('scriptStudio.suggestions.vars'),
  },
  {
    label: 'files',
    type: 'var',
    insert: 'files',
    detail: 'files',
    description: t('scriptStudio.suggestions.files'),
  },
  {
    label: 'http',
    type: 'var',
    insert: 'http',
    detail: 'http',
    description: t('scriptStudio.suggestions.http'),
  },
  {
    label: 'scripts',
    type: 'var',
    insert: 'scripts',
    detail: 'scripts',
    description: t('scriptStudio.suggestions.scripts'),
  },
  {
    label: 'console',
    type: 'var',
    insert: 'console',
    detail: 'console',
    description: t('scriptStudio.suggestions.console'),
  },
  {
    label: 'args',
    type: 'var',
    insert: 'args',
    detail: 'args',
    description: t('scriptStudio.suggestions.args'),
  },
  {
    label: 'JSON',
    type: 'var',
    insert: 'JSON',
    detail: 'JSON',
    description: t('scriptStudio.suggestions.json'),
  },
  {
    label: 'Math',
    type: 'var',
    insert: 'Math',
    detail: 'Math',
    description: t('scriptStudio.suggestions.math'),
  },
]);

const studioScripts = computed<IScriptListItem[]>(() =>
  records.value.map(record => {
    if (runningName.value === record.name) return { name: record.name, state: SCRIPT_STATE.ACTIVE };
    const hasError = Boolean(runErrors.value[record.id]);
    return { name: record.name, state: SCRIPT_STATE.LOADED | (hasError ? SCRIPT_STATE.ERROR : 0) };
  }),
);

const runtimeError = computed(() => (currentId.value === null ? '' : runErrors.value[currentId.value] ?? ''));

const permissionSummary = computed(() => {
  const value = permissions.value;
  const access = (read: boolean, write: boolean): string => (read ? (write ? 'rw' : 'r') : write ? 'w' : 'off');
  const parts = [
    `${t('scriptStudio.permEntities')}:${access(value.entities.read, value.entities.write)}`,
    `${t('scriptStudio.permHistory')}:${value.history.read ? 'r' : 'off'}`,
    `${t('scriptStudio.permVars')}:${access(value.vars.read, value.vars.write)}`,
    `${t('scriptStudio.permFiles')}:${access(value.files.read, value.files.write)}`,
    `${t('scriptStudio.permHttp')}:${value.http.enabled ? value.http.methods.join('/') || 'on' : 'off'}`,
    `${t('scriptStudio.permScripts')}:${value.scripts.call ? value.scripts.allow.join('/') || 'on' : 'off'}`,
  ];
  return parts.join(', ');
});

const metrics = computed<IRuntimeMetric[]>(() => {
  const errorText = runtimeError.value || t('scriptStudio.noError');
  const lastRun = currentId.value === null ? '—' : lastRuns.value[currentId.value] ?? '—';
  return [
    { key: 'saved', label: t('scriptStudio.savedCount'), value: `${records.value.length}/${MAX_SCRIPTS}` },
    { key: 'id', label: 'ID', value: currentId.value === null ? t('scriptStudio.stateNotSaved') : String(currentId.value) },
    { key: 'timeout', label: t('scriptStudio.timeout'), value: `${timeoutMs.value} ${t('scriptStudio.ms')}` },
    { key: 'memory', label: t('scriptStudio.memory'), value: `${memoryMb.value} ${t('scriptStudio.mb')}` },
    {
      key: 'permissions',
      label: t('scriptStudio.permissions'),
      value: permissionSummary.value,
      title: permissionSummary.value,
    },
    { key: 'lastRun', label: t('scriptStudio.lastRun'), value: lastRun },
    {
      key: 'lastError',
      label: t('scriptStudio.lastError'),
      value: errorText,
      isError: Boolean(runtimeError.value),
      title: errorText,
    },
  ];
});

const timeoutInput = computed({
  get: () => String(timeoutMs.value),
  set: (value: string) => {
    const parsed = parseNumberInput(value, 100, 30_000);
    if (parsed !== null) timeoutMs.value = parsed;
  },
});
const memoryInput = computed({
  get: () => String(memoryMb.value),
  set: (value: string) => {
    const parsed = parseNumberInput(value, 16, 256);
    if (parsed !== null) memoryMb.value = parsed;
  },
});
const quotaInput = computed({
  get: () => String(permissions.value.files.quotaMb),
  set: (value: string) => {
    const parsed = parseNumberInput(value, 0, 1024);
    if (parsed !== null) permissions.value.files.quotaMb = parsed;
  },
});
const httpAllowInput = computed({
  get: () => permissions.value.http.allow.join(', '),
  set: (value: string) => {
    permissions.value.http.allow = parseList(value);
  },
});
const scriptsAllowInput = computed({
  get: () => permissions.value.scripts.allow.join(', '),
  set: (value: string) => {
    permissions.value.scripts.allow = parseList(value);
  },
});

function createDefaultPermissions(): IScriptPermissions {
  return {
    entities: { read: true, write: false },
    history: { read: true },
    vars: { read: true, write: false },
    files: { read: false, write: false, quotaMb: DEFAULT_QUOTA_MB },
    http: { enabled: false, allow: [], methods: ['GET', 'POST'] },
    scripts: { call: false, allow: [] },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function toBool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function toNumber(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(Math.max(Math.round(num), min), max);
}

function toList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return Array.from(
    new Set(
      value
        .filter((item): item is string => typeof item === 'string')
        .map(item => item.trim())
        .filter(Boolean),
    ),
  );
}

function normalizePermissions(value: unknown): IScriptPermissions {
  const root = asRecord(value);
  const entities = asRecord(root.entities);
  const history = asRecord(root.history);
  const vars = asRecord(root.vars);
  const files = asRecord(root.files);
  const http = asRecord(root.http);
  const scriptsSection = asRecord(root.scripts);
  return {
    entities: {
      read: toBool(entities.read, true),
      write: toBool(entities.write, false),
    },
    history: { read: toBool(history.read, true) },
    vars: {
      read: toBool(vars.read, true),
      write: toBool(vars.write, false),
    },
    files: {
      read: toBool(files.read, false),
      write: toBool(files.write, false),
      quotaMb: toNumber(files.quotaMb, DEFAULT_QUOTA_MB, 0, 1024),
    },
    http: {
      enabled: toBool(http.enabled, false),
      allow: toList(http.allow, []),
      methods: toList(http.methods, ['GET', 'POST']).map(method => method.toUpperCase()),
    },
    scripts: {
      call: toBool(scriptsSection.call, false),
      allow: toList(scriptsSection.allow, []),
    },
  };
}

function normalizeRecord(value: IScriptRecord): IScriptRecord {
  const root = asRecord(value);
  return {
    ...value,
    id: Number(value.id),
    name: typeof root.name === 'string' ? root.name : '',
    code: typeof root.code === 'string' ? root.code : '',
    timeoutMs: toNumber(value.timeoutMs, DEFAULT_TIMEOUT_MS, 100, 30_000),
    memoryMb: toNumber(value.memoryMb, DEFAULT_MEMORY_MB, 16, 256),
    enabled: toBool(value.enabled, true),
    permissions: normalizePermissions(value.permissions),
  };
}

function parseList(value: string): string[] {
  return Array.from(
    new Set(
      value
        .split(/[\n,]+/)
        .map(item => item.trim())
        .filter(Boolean),
    ),
  );
}

function parseNumberInput(value: string, min: number, max: number): number | null {
  if (value.trim() === '') return null;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(Math.max(Math.round(parsed), min), max);
}

function settingsSnapshot(): string {
  return JSON.stringify({
    timeoutMs: timeoutMs.value,
    memoryMb: memoryMb.value,
    enabled: enabled.value,
    permissions: normalizePermissions(permissions.value),
  });
}

function formatTime(date = new Date()): string {
  return date.toTimeString().slice(0, 8);
}

function formatOutput(output: unknown): string {
  if (typeof output === 'string') return output;
  try {
    const json = JSON.stringify(output);
    return json ?? String(output);
  } catch {
    return String(output);
  }
}

function buildRunLogs(result: IScriptRunResult): IScriptLog[] {
  const time = formatTime();
  const entries: IScriptLog[] = (result.logs ?? []).map(log => ({
    time,
    text: typeof log?.message === 'string' ? log.message : String(log?.message ?? ''),
  }));
  if (result.output !== undefined) {
    entries.push({ time, text: `→ ${formatOutput(result.output)}` });
  }
  if (!result.ok && result.error) {
    entries.push({ time, text: `${result.error.kind}: ${result.error.message}` });
  }
  return entries;
}

function toggleMethod(method: string, checked: boolean): void {
  const methods = permissions.value.http.methods;
  if (checked) {
    if (!methods.includes(method)) permissions.value.http.methods = [...methods, method];
    return;
  }
  permissions.value.http.methods = methods.filter(item => item !== method);
}

function applySettings(record: IScriptRecord): void {
  timeoutMs.value = record.timeoutMs;
  memoryMb.value = record.memoryMb;
  enabled.value = record.enabled;
  permissions.value = normalizePermissions(record.permissions);
}

function resetSettings(): void {
  timeoutMs.value = DEFAULT_TIMEOUT_MS;
  memoryMb.value = DEFAULT_MEMORY_MB;
  enabled.value = true;
  permissions.value = createDefaultPermissions();
}

function upsertRecord(record: IScriptRecord): void {
  const index = records.value.findIndex(item => item.id === record.id);
  records.value = index === -1
    ? [...records.value, record]
    : records.value.map((item, itemIndex) => (itemIndex === index ? record : item));
}

async function refreshList(): Promise<void> {
  const response = await api.get<{ scripts: IScriptRecord[] }>('/scripts');
  records.value = (response.scripts ?? []).map(record => normalizeRecord(record));
}

async function runNamed(scriptName: string): Promise<boolean> {
  if (runningName.value) return false;
  const record = records.value.find(item => item.name === scriptName);
  if (!record) return false;
  runningName.value = scriptName;
  const nextErrors = { ...runErrors.value };
  delete nextErrors[record.id];
  runErrors.value = nextErrors;
  try {
    const response = await api.post<{ result: IScriptRunResult }>(`/scripts/${record.id}/run`);
    const result = response.result;
    const time = formatTime();
    lastRuns.value = {
      ...lastRuns.value,
      [record.id]: `${time}${typeof result.durationMs === 'number' ? ` · ${result.durationMs} ${t('scriptStudio.ms')}` : ''}`,
    };
    if (currentId.value === record.id) logs.value = buildRunLogs(result);
    if (!result.ok) {
      const errorText = result.error ? `${result.error.kind}: ${result.error.message}` : t('scriptStudio.stateError');
      runErrors.value = { ...runErrors.value, [record.id]: result.error?.message ?? errorText };
    }
    return result.ok;
  } catch (error) {
    const errorText = getMessageText(error);
    runErrors.value = { ...runErrors.value, [record.id]: errorText };
    if (currentId.value === record.id) {
      logs.value = [...logs.value, { time: formatTime(), text: errorText }];
    }
    return false;
  } finally {
    runningName.value = null;
  }
}

function getMessageText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const adapter: IScriptStudioAdapter = {
  options: {
    importAccept: '.js,.txt',
    defaultSuggestions: false,
    maxScripts: MAX_SCRIPTS,
  },
  scripts: studioScripts,
  logs,
  isVmAvailable: () => true,
  isBusy: () => runningName.value !== null,
  onSourceChange: (source: string) => {
    code.value = source;
  },
  refresh: refreshList,
  load: async (scriptName: string) => {
    const record = records.value.find(item => item.name === scriptName);
    if (!record) return null;
    currentId.value = record.id;
    applySettings(record);
    code.value = record.code;
    logs.value = [];
    editorErrors.value = [];
    return { name: record.name, source: record.code };
  },
  save: async (payload: IScriptStudioSavePayload) => {
    if (!payload.source.trim()) {
      throw new Error(translate('scriptStudio.codeRequired'));
    }
    const normalizedPermissions = normalizePermissions(permissions.value);
    permissions.value = normalizedPermissions;
    const body = {
      name: payload.name,
      code: payload.source,
      timeoutMs: timeoutMs.value,
      memoryMb: memoryMb.value,
      enabled: enabled.value,
      permissions: normalizedPermissions,
    };
    const response = currentId.value === null
      ? await api.post<{ script: IScriptRecord }>('/scripts', { body: JSON.stringify(body) })
      : await api.patch<{ script: IScriptRecord }>(`/scripts/${currentId.value}`, { body: JSON.stringify(body) });
    const saved = normalizeRecord(response.script);
    currentId.value = saved.id;
    code.value = payload.source;
    upsertRecord(saved);
    if (payload.runAfter) await runNamed(saved.name);
    return { name: saved.name };
  },
  remove: async (scriptName: string) => {
    const record = records.value.find(item => item.name === scriptName);
    if (!record) return;
    await api.delete(`/scripts/${record.id}`);
    if (currentId.value === record.id) currentId.value = null;
    records.value = records.value.filter(item => item.id !== record.id);
  },
  run: async (scriptName: string) => {
    await runNamed(scriptName);
  },
  stop: async () => undefined,
  stopAll: async () => {
    runErrors.value = {};
  },
  clearLogs: () => {
    logs.value = [];
  },
  rename: async (oldName: string, nextName: string) => {
    const record = records.value.find(item => item.name === oldName);
    if (!record) throw new Error(translate('scriptStudio.nameTaken'));
    const normalizedPermissions = normalizePermissions(permissions.value);
    permissions.value = normalizedPermissions;
    const body = {
      name: nextName,
      code: code.value.trim() ? code.value : record.code,
      timeoutMs: timeoutMs.value,
      memoryMb: memoryMb.value,
      enabled: enabled.value,
      permissions: normalizedPermissions,
    };
    const response = await api.patch<{ script: IScriptRecord }>(`/scripts/${record.id}`, { body: JSON.stringify(body) });
    const saved = normalizeRecord(response.script);
    upsertRecord(saved);
    return saved.name;
  },
  onRenameValidation: (candidate: string) => {
    const duplicate = records.value.some(item => item.name === candidate && item.id !== currentId.value);
    return duplicate ? translate('scriptStudio.nameTaken') : null;
  },
  getSettingsSignature: settingsSnapshot,
  resetDraft: () => {
    currentId.value = null;
    code.value = '';
    resetSettings();
    logs.value = [];
    editorErrors.value = [];
  },
  getManifest: () => manifest,
  getErrors: () => editorErrors.value,
  getSuggestions: () => deviceSuggestions.value,
  getArgumentCompletions: () => [],
  getStackMax: () => null,
  getByteCount: () => code.value.length,
  getMetrics: () => metrics.value,
};
</script>
