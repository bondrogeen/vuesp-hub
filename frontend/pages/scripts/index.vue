<template>
  <div>
    <div class="mb-6">
      <h1>{{ t('scripts.title') }}</h1>
    </div>

    <VCard variant="glass" padding="none" class="flex min-w-0 flex-col">
      <ScriptStudioToolbar
        :t="translate"
        :name="name"
        :is-busy="isBusy"
        :is-vm-available="true"
        :is-settings-open="isSettingsOpen"
        :is-download-available="isDownloadAvailable"
        :is-dirty="isDirty"
        @save="saveCurrent(false)"
        @rename="isRenameOpen = true"
        @reload="onReloadCurrent"
        @import="onImportClick"
        @download="onDownload"
        @stop-all="onStopAllScripts"
        @toggle-settings="isSettingsOpen = !isSettingsOpen"
      />

      <ScriptStudioMetrics v-if="isSettingsOpen" :t="translate" :metrics="metrics">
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
      </ScriptStudioMetrics>

      <ScriptStudioTabs
        :t="translate"
        :scripts="studioScripts"
        :active-name="name"
        :draft-name="draftName"
        :is-busy="isBusy"
        :is-dirty="isDirty"
        :max-scripts="MAX_SCRIPTS"
        :ran-name="ranName"
        @select="onSelectScript"
        @toggle-run="onToggleRun"
        @remove="onAskDelete"
        @create="onNewScript"
      />

      <BytecodeEditor
        ref="editorRef"
        v-model="code"
        :manifest="manifest"
        :script-names="scriptNames"
        :errors="editorErrors"
        :device-suggestions="deviceSuggestions"
        :line-count="lineCount"
        :byte-count="byteCount"
        :stack-max="null"
        :t="translate"
        @save="saveCurrent(false)"
        @run="onRunShortcut"
      />

      <ScriptStudioLogs
        :t="translate"
        :name="name"
        :logs="logs"
        @clear="onClearLogs"
        @update:count="logsCount = $event"
      />
    </VCard>

    <ScriptDeleteDialog
      v-if="deleteTarget"
      :t="translate"
      :name="deleteTarget"
      :is-busy="isBusy"
      @confirm="onConfirmDelete"
      @close="deleteTarget = null"
    />
    <ScriptRenameDialog
      v-if="isRenameOpen"
      :t="translate"
      :name="name"
      :is-busy="isBusy"
      @save="onRenameSave"
      @close="isRenameOpen = false"
    />
    <ScriptDiscardDialog
      v-if="discardAction"
      :t="translate"
      @save="onDiscardSave"
      @discard="onDiscardDiscard"
      @cancel="discardAction = null"
    />
    <input ref="importInput" type="file" accept=".js,.txt" class="hidden" @change="onImportFile" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  SCRIPT_NAME_MAX_LENGTH,
  SCRIPT_STATE,
  ScriptDeleteDialog,
  ScriptDiscardDialog,
  ScriptRenameDialog,
  ScriptStudioLogs,
  ScriptStudioMetrics,
  ScriptStudioTabs,
  ScriptStudioToolbar,
  VCard,
  VCheckbox,
  VTextField,
  downloadBlob,
  isValidScriptName,
} from 'vuesp-components/components';
import type { IRuntimeMetric, IScriptListItem, IScriptLog, ISuggestion } from 'vuesp-components/components';
import { BytecodeEditor } from 'vuesp-components/script';
import type { CapabilityManifest, CompileError } from 'vuesp-components/script/core';

import { api } from '@/utils/helpers.ts';
import type { IScriptPermissions, IScriptRecord, IScriptRunResult } from '@/types';

type TDiscardAction =
  | { type: 'select'; name: string }
  | { type: 'run'; name: string }
  | { type: 'reload' }
  | { type: 'new' }
  | { type: 'import'; fileName: string; source: string };

const MAX_SCRIPTS = 50;
const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_MEMORY_MB = 64;
const DEFAULT_QUOTA_MB = 5;
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'DELETE'] as const;
const RAN_FLASH_MS = 2_500;

const { t } = useI18n();
const translate = (key: string, params?: Record<string, string | number>): string => String(t(key, params ?? {}));

const scripts = ref<IScriptRecord[]>([]);
const currentId = ref<number | null>(null);
const name = ref('');
const code = ref('');
const savedName = ref('');
const savedCode = ref('');
const timeoutMs = ref(DEFAULT_TIMEOUT_MS);
const memoryMb = ref(DEFAULT_MEMORY_MB);
const enabled = ref(true);
const permissions = ref<IScriptPermissions>(createDefaultPermissions());
const savedSettings = ref('');

const logs = ref<IScriptLog[]>([]);
const logsCount = ref(0);
const editorErrors = ref<CompileError[]>([]);
const runErrors = ref<Record<number, string>>({});
const lastRuns = ref<Record<number, string>>({});
const ranName = ref<string | null>(null);

const isLoading = ref(true);
const isSaving = ref(false);
const isDeleting = ref(false);
const runningName = ref<string | null>(null);
const isSettingsOpen = ref(false);
const isRenameOpen = ref(false);
const deleteTarget = ref<string | null>(null);
const discardAction = ref<TDiscardAction | null>(null);

const editorRef = useTemplateRef<InstanceType<typeof BytecodeEditor>>('editorRef');
const importInput = useTemplateRef<HTMLInputElement>('importInput');

let ranTimer: ReturnType<typeof setTimeout> | null = null;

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

const isBusy = computed(() => isLoading.value || isSaving.value || isDeleting.value || runningName.value !== null);
const isDirty = computed(
  () => code.value !== savedCode.value || name.value !== savedName.value || settingsSnapshot() !== savedSettings.value,
);
const currentRecord = computed(
  () => (currentId.value === null ? null : scripts.value.find(record => record.id === currentId.value) ?? null),
);
const draftName = computed(() => {
  if (!name.value) return null;
  return scripts.value.some(record => record.name === name.value) ? null : name.value;
});
const isDownloadAvailable = computed(() => Boolean(code.value.trim()));
const scriptNames = computed(() => scripts.value.map(record => record.name));
const lineCount = computed(() => code.value.split('\n').length);
const byteCount = computed(() => code.value.length);

const studioScripts = computed<IScriptListItem[]>(() =>
  scripts.value.map(record => {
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
    { key: 'saved', label: t('scriptStudio.savedCount'), value: `${scripts.value.length}/${MAX_SCRIPTS}` },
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

function getMessageText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTime(date = new Date()): string {
  return date.toTimeString().slice(0, 8);
}

function pushLog(text: string): void {
  logs.value.push({ time: formatTime(), text });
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

function flashRan(scriptName: string): void {
  ranName.value = scriptName;
  if (ranTimer) clearTimeout(ranTimer);
  ranTimer = setTimeout(() => {
    ranName.value = null;
    ranTimer = null;
  }, RAN_FLASH_MS);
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
  savedSettings.value = settingsSnapshot();
}

function resetSettings(): void {
  timeoutMs.value = DEFAULT_TIMEOUT_MS;
  memoryMb.value = DEFAULT_MEMORY_MB;
  enabled.value = true;
  permissions.value = createDefaultPermissions();
  savedSettings.value = settingsSnapshot();
}

function loadScript(scriptName: string): void {
  const record = scripts.value.find(item => item.name === scriptName);
  if (!record) return;
  currentId.value = record.id;
  name.value = record.name;
  code.value = record.code;
  savedName.value = record.name;
  savedCode.value = record.code;
  applySettings(record);
  logs.value = [];
  editorErrors.value = [];
  ranName.value = null;
}

function createNewScript(): void {
  let index = 1;
  while (scripts.value.some(script => script.name === `script${index}`)) index += 1;
  currentId.value = null;
  name.value = `script${index}`;
  code.value = '';
  savedName.value = '';
  savedCode.value = '';
  resetSettings();
  logs.value = [];
  editorErrors.value = [];
  ranName.value = null;
  void nextTick(() => editorRef.value?.focus());
}

async function refreshList(): Promise<void> {
  const response = await api.get<{ scripts: IScriptRecord[] }>('/scripts');
  scripts.value = (response.scripts ?? []).map(record => normalizeRecord(record));
}

async function loadInitial(): Promise<void> {
  isLoading.value = true;
  try {
    await refreshList();
    const preferred = scripts.value.find(record => record.name === 'boot') ?? scripts.value[0];
    if (preferred) loadScript(preferred.name);
    else createNewScript();
  } catch (error) {
    pushLog(getMessageText(error));
  } finally {
    isLoading.value = false;
  }
}

async function reloadCurrent(): Promise<void> {
  isLoading.value = true;
  try {
    await refreshList();
    if (currentId.value === null) {
      createNewScript();
      return;
    }
    const record = currentRecord.value ?? scripts.value[0] ?? null;
    if (record) loadScript(record.name);
    else createNewScript();
  } catch (error) {
    pushLog(getMessageText(error));
  } finally {
    isLoading.value = false;
  }
}

async function onReloadCurrent(): Promise<void> {
  if (isBusy.value) return;
  if (isDirty.value) {
    discardAction.value = { type: 'reload' };
    return;
  }
  await reloadCurrent();
}

async function runNamed(scriptName: string): Promise<boolean> {
  if (runningName.value) return false;
  const record = scripts.value.find(item => item.name === scriptName);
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
    flashRan(scriptName);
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

async function saveCurrent(isRunAfterSave: boolean): Promise<boolean> {
  if (isBusy.value) return false;
  const targetName = name.value.trim();
  if (!isValidScriptName(targetName)) {
    pushLog(t('scriptStudio.nameHint'));
    return false;
  }
  if (!code.value.trim()) {
    pushLog(t('scriptStudio.codeRequired'));
    return false;
  }
  if (scripts.value.some(record => record.name === targetName && record.id !== currentId.value)) {
    pushLog(t('scriptStudio.nameTaken'));
    return false;
  }
  const normalizedPermissions = normalizePermissions(permissions.value);
  permissions.value = normalizedPermissions;
  const payload = {
    name: targetName,
    code: code.value,
    timeoutMs: timeoutMs.value,
    memoryMb: memoryMb.value,
    enabled: enabled.value,
    permissions: normalizedPermissions,
  };
  isSaving.value = true;
  try {
    const response = currentId.value === null
      ? await api.post<{ script: IScriptRecord }>('/scripts', { body: JSON.stringify(payload) })
      : await api.patch<{ script: IScriptRecord }>(`/scripts/${currentId.value}`, { body: JSON.stringify(payload) });
    const saved = normalizeRecord(response.script);
    currentId.value = saved.id;
    if (name.value.trim() === targetName) name.value = saved.name;
    savedName.value = saved.name;
    savedCode.value = payload.code;
    savedSettings.value = settingsSnapshot();
    await refreshList();
    if (isRunAfterSave) await runNamed(saved.name);
    return true;
  } catch (error) {
    pushLog(getMessageText(error));
    return false;
  } finally {
    isSaving.value = false;
  }
}

async function onRunShortcut(): Promise<void> {
  if (isBusy.value) return;
  if (isDirty.value) {
    await saveCurrent(true);
    return;
  }
  if (name.value && scripts.value.some(record => record.name === name.value)) {
    await runNamed(name.value);
  }
}

async function onSelectScript(script: IScriptListItem): Promise<void> {
  if (isBusy.value) return;
  if (script.name === name.value) return;
  if (isDirty.value) {
    discardAction.value = { type: 'select', name: script.name };
    return;
  }
  loadScript(script.name);
}

async function onToggleRun(script: IScriptListItem): Promise<void> {
  if (isBusy.value) return;
  if (script.name === name.value && isDirty.value) {
    await saveCurrent(true);
    return;
  }
  if (script.name !== name.value) {
    if (isDirty.value) {
      discardAction.value = { type: 'run', name: script.name };
      return;
    }
    loadScript(script.name);
    if (name.value !== script.name) return;
  }
  await runNamed(script.name);
}

function onAskDelete(scriptName: string): void {
  deleteTarget.value = scriptName;
}

async function onConfirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target || isBusy.value) return;
  const record = scripts.value.find(item => item.name === target);
  if (!record) {
    deleteTarget.value = null;
    return;
  }
  isDeleting.value = true;
  try {
    await api.delete(`/scripts/${record.id}`);
    deleteTarget.value = null;
    const wasCurrent = currentId.value === record.id;
    await refreshList();
    if (wasCurrent) {
      const next = scripts.value[0] ?? null;
      if (next) loadScript(next.name);
      else createNewScript();
    }
  } catch (error) {
    pushLog(getMessageText(error));
  } finally {
    isDeleting.value = false;
  }
}

function onNewScript(): void {
  if (isBusy.value) return;
  if (scripts.value.length >= MAX_SCRIPTS) {
    pushLog(t('scriptStudio.scriptsLimit'));
    return;
  }
  if (isDirty.value) {
    discardAction.value = { type: 'new' };
    return;
  }
  createNewScript();
}

function scriptNameFromFile(fileName: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').toLowerCase();
  let candidate = base
    .replace(/[^a-z0-9_-]/g, '_')
    .replace(/^[^a-z_]/, '_')
    .slice(0, SCRIPT_NAME_MAX_LENGTH);
  if (!isValidScriptName(candidate)) candidate = 'imported';
  if (scripts.value.some(script => script.name === candidate)) {
    let index = 2;
    let next = candidate;
    while (scripts.value.some(script => script.name === next)) {
      const suffix = String(index);
      next = `${candidate.slice(0, SCRIPT_NAME_MAX_LENGTH - suffix.length)}${suffix}`;
      index += 1;
    }
    candidate = next;
  }
  return candidate;
}

function applyImported(importedName: string, text: string): void {
  currentId.value = null;
  name.value = importedName;
  code.value = text;
  savedName.value = '';
  savedCode.value = '';
  resetSettings();
  logs.value = [];
  editorErrors.value = [];
  ranName.value = null;
  void nextTick(() => editorRef.value?.focus());
}

function onImportClick(): void {
  if (isBusy.value) return;
  importInput.value?.click();
}

async function onImportFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  let text = '';
  try {
    text = await file.text();
  } catch (error) {
    pushLog(getMessageText(error));
    return;
  }
  if (!text.trim()) {
    pushLog(t('scriptStudio.importEmpty'));
    return;
  }
  if (isDirty.value) {
    discardAction.value = { type: 'import', fileName: file.name, source: text };
    return;
  }
  applyImported(scriptNameFromFile(file.name), text);
}

async function runDiscardAction(): Promise<void> {
  const action = discardAction.value;
  discardAction.value = null;
  if (!action) return;
  if (action.type === 'select') {
    loadScript(action.name);
  } else if (action.type === 'run') {
    loadScript(action.name);
    if (name.value === action.name) await runNamed(action.name);
  } else if (action.type === 'reload') {
    await reloadCurrent();
  } else if (action.type === 'new') {
    createNewScript();
  } else if (action.type === 'import') {
    applyImported(scriptNameFromFile(action.fileName), action.source);
  }
}

async function onDiscardSave(): Promise<void> {
  if (!(await saveCurrent(false))) return;
  await runDiscardAction();
}

async function onDiscardDiscard(): Promise<void> {
  await runDiscardAction();
}

function onDownload(): void {
  if (!code.value.trim()) return;
  downloadBlob(code.value, `${name.value || 'script'}.js`, 'text/javascript');
}

function onRenameSave(nextName: string): void {
  const trimmed = nextName.trim();
  if (!isValidScriptName(trimmed)) {
    pushLog(t('scriptStudio.nameHint'));
    return;
  }
  if (scripts.value.some(script => script.name === trimmed && script.id !== currentId.value)) {
    pushLog(t('scriptStudio.nameTaken'));
    return;
  }
  isRenameOpen.value = false;
  if (trimmed === name.value) return;
  name.value = trimmed;
}

function onClearLogs(): void {
  logs.value = [];
}

function onStopAllScripts(): void {
  if (isBusy.value) return;
  ranName.value = null;
  runErrors.value = {};
}

onMounted(() => void loadInitial());

onBeforeUnmount(() => {
  if (ranTimer) {
    clearTimeout(ranTimer);
    ranTimer = null;
  }
});
</script>
