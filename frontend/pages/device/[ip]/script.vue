<template>
  <main class="flex-auto max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div class="mb-6">
      <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ deviceName }}</h1>
      <p class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('deviceMenu.script') }}</p>
    </div>

    <VCard v-if="!isVmAvailable && !isLoading" :title="t('deviceMenu.script')">
      <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('scriptStudio.noVm') }}</p>
    </VCard>

    <VCard v-else variant="glass" padding="none">
      <ScriptStudioTabs
        :t="t"
        :scripts="scripts"
        :active-name="name"
        :draft-name="draftName"
        :is-busy="isBusy"
        :is-dirty="isDirty"
        :max-scripts="maxScripts"
        :ran-name="ranName"
        @select="onSelect"
        @toggle-run="onToggleRun"
        @remove="deleteTarget = $event"
        @create="onCreate"
      />

      <ScriptStudioToolbar
        :t="t"
        :name="name"
        :is-busy="isBusy"
        :is-vm-available="isVmAvailable"
        :is-settings-open="isSettingsOpen"
        :is-download-available="isDownloadAvailable"
        :is-dirty="isDirty"
        @save="onSave"
        @reload="onReload"
        @stop-all="onStopAll"
        @toggle-settings="isSettingsOpen = !isSettingsOpen"
        @rename="isRenameOpen = true"
        @import="importInput?.click()"
        @download="onDownload"
      />

      <ScriptStudioMetrics v-if="isSettingsOpen" :metrics="metrics" />

      <div class="p-3 sm:p-4">
        <BytecodeEditor
          v-if="manifest"
          ref="editor"
          v-model="source"
          :manifest="manifest"
          :script-names="scriptNames"
          :errors="result?.errors ?? []"
          :device-suggestions="suggestions"
          :line-count="lineCount"
          :byte-count="byteCount"
          :stack-max="stackMax"
          :t="t"
          @save="onSave"
          @run="onRunShortcut"
        />
      </div>

      <ScriptStudioActionBar
        :t="t"
        :logs-count="logs.length"
        :line-count="lineCount"
        :byte-count="byteCount"
        :stack-max="stackMax"
        @details="isDetailsOpen = true"
        @show-logs="showLogs = !showLogs"
      />

      <ScriptStudioLogs v-if="showLogs" :t="t" :name="name" :logs="logs" @clear="logs = []" />
    </VCard>

    <input ref="importInput" type="file" accept=".js,.txt,text/javascript,text/plain" class="hidden" @change="onImportFile" />
    <ScriptDeleteDialog v-if="deleteTarget" :t="t" :name="deleteTarget" :is-busy="isBusy" @confirm="onConfirmDelete" @close="deleteTarget = null" />
    <ScriptDetailsDialog v-if="isDetailsOpen" :t="t" :disassembly="disassembly" :hex="hex" @close="isDetailsOpen = false" />
    <ScriptRenameDialog v-if="isRenameOpen" :t="t" :name="name" :is-busy="isBusy" @save="onRenameSave" @close="isRenameOpen = false" />
  </main>
</template>

<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useTemplateRef, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import {
  BlockBreadcrumb as VBreadcrumb,
  ScriptDeleteDialog,
  ScriptDetailsDialog,
  ScriptStudioActionBar,
  ScriptRenameDialog,
  ScriptStudioLogs,
  ScriptStudioMetrics,
  ScriptStudioTabs,
  ScriptStudioToolbar,
  VCard,
} from 'vuesp-components/components';
import type { IRuntimeMetric, IScriptListItem } from 'vuesp-components/types';

interface IScriptStatus {
  key?: number;
  result: number;
  state: number;
  packError: number;
  requestId: number;
  error: number;
  errorPc: number;
  name: string;
}
import { BytecodeEditor, downloadBlob, getScriptResultName, hexDump, toArrayBuffer } from 'vuesp-components/script';
import { compile, configureScriptCore, decompile, disassemble } from 'vuesp-components/script/core';
import type { CapabilityManifest, CompileResult } from 'vuesp-components/script/core';

import { useWebSocketStore } from '@/stores/WebSocketStore';
import { api } from '@/utils/helpers.ts';

const route = useRoute();
const { t } = useI18n();
const store = useWebSocketStore();
const { menus, list, events } = storeToRefs(store);

const ip = computed(() => decodeURIComponent(String((route.params as { ip?: string }).ip ?? '')));
const deviceName = computed(() => list.value.find(item => item.ip === ip.value)?.name ?? ip.value);
const recordId = computed(() => menus.value.find(item => item.ip === ip.value)?.recordId);

const scripts = ref<IScriptListItem[]>([]);
const manifest = ref<CapabilityManifest | null>(null);
const suggestions = ref<Array<{ label: string; type: 'word' | 'func' | 'var' | 'event'; description?: string; insert?: string; detail?: string }>>([]);
const result = ref<CompileResult | null>(null);
const source = ref('');
const savedSource = ref('');
const name = ref('');
const savedName = ref('');
const isLoading = ref(true);
const isBusy = ref(false);
const isSettingsOpen = ref(true);
const showLogs = ref(true);
const isDetailsOpen = ref(false);
const isRenameOpen = ref(false);
const deleteTarget = ref<string | null>(null);
const ranName = ref<string | null>(null);
const runtime = ref<IScriptStatus | null>(null);
const logs = ref<Array<{ time: string; text: string; type?: number }>>([]);

const editorRef = useTemplateRef<InstanceType<typeof BytecodeEditor>>('editor');
const importInput = useTemplateRef<HTMLInputElement>('importInput');

const isDirty = computed(() => source.value !== savedSource.value || name.value !== savedName.value);
const draftName = computed(() => (name.value ? name.value : null));
const scriptNames = computed(() => scripts.value.map(script => script.name));
const isVmAvailable = computed(() => Boolean(manifest.value));
const isDownloadAvailable = computed(() => Boolean(source.value.trim()));
const lineCount = computed(() => source.value.split('\n').length);
const byteCount = computed(() => result.value?.bytecode?.length ?? 0);
const stackMax = computed(() => result.value?.stats?.stackMax ?? null);
const maxScripts = computed(() => manifest.value?.maxScripts ?? 0);
const hex = computed(() => result.value?.bytecode ? hexDump(result.value.bytecode) : '');
const disassembly = computed(() => {
  if (!result.value?.bytecode) return '';
  try {
    return disassemble(result.value.bytecode);
  } catch {
    return '';
  }
});

const loadedCount = computed(() => scripts.value.filter(script => (script.state & 2) !== 0).length);
const metrics = computed<IRuntimeMetric[]>(() => [
  { key: 'scripts', label: t('scriptStudio.savedCount'), value: `${scripts.value.length}/${maxScripts.value}` },
  { key: 'cacheSlots', label: t('scriptStudio.cacheSlots'), value: String(manifest.value?.cacheSlots ?? '—') },
  { key: 'vm', label: 'VM', value: `v${manifest.value?.vm ?? '—'}` },
  { key: 'vmScripts', label: t('scriptStudio.vmScripts'), value: String(loadedCount.value) },
  { key: 'lastError', label: t('scriptStudio.lastError'), value: runtime.value?.error ? String(runtime.value.error) : t('scriptStudio.noError'), isError: Boolean(runtime.value?.error) },
]);

const getDeviceUrl = (path: string): string => {
  if (!recordId.value) throw new Error('Device is not connected');
  return `/api/v1/device/${recordId.value}/http${path}`;
};

const loadCapabilities = async (): Promise<void> => {
  if (!recordId.value) return;
  const profile = await api.get<{ struct?: Record<string, unknown>; constants?: { items?: Record<string, unknown>; args?: Record<string, unknown> }; suggestions?: typeof suggestions.value; locales?: Record<string, unknown> }>(`/device/${recordId.value}/http/default.json`);
  suggestions.value = Array.isArray(profile.suggestions) ? profile.suggestions : [];
  const capabilities = await api.get<CapabilityManifest>(`/device/${recordId.value}/http/vm/capabilities`);
  manifest.value = capabilities;
  configureScriptCore({ manifest: capabilities });
  const constants = (profile.constants ?? {}) as { items?: Record<string, { value: number | string | boolean; type?: string; result?: string; group?: string; description?: string }>; args?: Record<string, readonly (string | null)[]> };
  if (constants.items) {
    manifest.value = {
      ...capabilities,
      constants: Object.entries(constants.items).map(([key, value]) => ({
        name: key,
        type: (value.type ?? 'int') as 'int' | 'uint' | 'float' | 'string' | 'bool',
        value: value.value,
        result: value.result as 'number' | 'string' | 'array' | undefined,
        group: value.group,
        description: value.description,
      })),
      constantArgs: constants.args,
    };
    configureScriptCore({ manifest: manifest.value });
  }
};

const loadList = async (): Promise<void> => {
  if (!recordId.value) return;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const response = await api.get<IScriptListItem[]>(`/device/${recordId.value}/http/vm/list`);
    scripts.value = Array.isArray(response) ? response : [];
    if (scripts.value.length) return;
    await new Promise(resolve => setTimeout(resolve, 700));
  }
};

const loadBytecode = async (scriptName: string): Promise<Uint8Array> => {
  if (!recordId.value) throw new Error('Device is not connected');
  const response = await fetch(getDeviceUrl(`/vm/bytecode?name=${encodeURIComponent(scriptName)}`), { credentials: 'same-origin' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
};

const uploadBytecode = async (scriptName: string, bytes: Uint8Array, requestId: number, run: boolean): Promise<void> => {
  if (!recordId.value) throw new Error('Device is not connected');
  const response = await fetch(getDeviceUrl(`/vm/bytecode?name=${encodeURIComponent(scriptName)}&request=${requestId}&run=${run ? 1 : 0}`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: toArrayBuffer(bytes),
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
};

let nextRequestId = Math.floor(Math.random() * 0xffff) + 1;
const pending = new Map<number, { resolve: (status: IScriptStatus) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();

const requestId = (): number => {
  const id = nextRequestId;
  nextRequestId = nextRequestId >= 0xffff ? 1 : nextRequestId + 1;
  return id;
};

const waitFor = (id: number): Promise<IScriptStatus> => new Promise((resolve, reject) => {
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error('script request timeout'));
  }, 8000);
  pending.set(id, { resolve, reject, timer });
});

const sendScript = (action: number, scriptName = '', flags = 0): Promise<IScriptStatus> => {
  const id = requestId();
  const promise = waitFor(id);
  store.sendDevice({ ip: ip.value, comm: 'SCRIPTCMD', data: { action, flags, requestId: id, name: scriptName } }, ack => {
    if (ack.status !== 'success') {
      pending.delete(id);
      promise.catch(() => undefined);
    }
  });
  return promise;
};

const SCRIPTACT = computed(() => (list.value.find(item => item.ip === ip.value)?.enums?.SCRIPTACT ?? {}) as Record<string, number>);
const SCRIPTRES = computed(() => (list.value.find(item => item.ip === ip.value)?.enums?.SCRIPTRES ?? {}) as Record<string, number>);

const assertOk = (status: IScriptStatus): void => {
  if (status.result !== (SCRIPTRES.value.OK ?? 0)) throw new Error(getScriptResultName(status.result));
};

const onStatus = (status: IScriptStatus): void => {
  runtime.value = status;
  if (status.name) {
    const script = scripts.value.find(item => item.name === status.name);
    if (script) script.state = status.state;
  }
  if (!status.requestId) return;
  const item = pending.get(status.requestId);
  if (!item) return;
  pending.delete(status.requestId);
  clearTimeout(item.timer);
  item.resolve(status);
};

const onMessage = (event: { ip?: string; key?: string; data?: unknown }): void => {
  if (event.ip !== ip.value || !event.data) return;
  const key = String(event.key ?? '').toUpperCase();
  if (key === 'SCRIPTSTATUS') {
    onStatus(event.data as IScriptStatus);
    return;
  }
  if (key === 'MESSAGE') {
    const message = event.data as { type?: number; text?: string };
    if (message.type === 0 && message.text) logs.value.push({ time: new Date().toLocaleTimeString(), text: message.text, type: 0 });
  }
};

const stop = watch(() => events.value.length, () => {
  const event = events.value[events.value.length - 1];
  if (event) onMessage(event);
}, { flush: 'sync' });

onUnmounted(() => {
  stop();
  for (const item of pending.values()) clearTimeout(item.timer);
  pending.clear();
});

const onRefresh = async (): Promise<void> => {
  try {
    await loadList();
  } catch (error) {
    console.warn(error);
  }
};

const onSelect = async (script: IScriptListItem): Promise<void> => {
  if (script.name === name.value) return;
  isBusy.value = true;
  try {
    const bytes = await loadBytecode(script.name);
    const decoded = decompile(bytes, { manifest: manifest.value ?? undefined });
    if (!decoded.ok || !decoded.source) throw new Error(decoded.errors.map(error => error.message).join('\n'));
    name.value = script.name;
    source.value = decoded.source;
    savedSource.value = decoded.source;
    savedName.value = script.name;
    result.value = { ...compile(decoded.source, { manifest: manifest.value ?? undefined }), bytecode: bytes, source: decoded.source };
  } catch (error) {
    console.warn(error);
  } finally {
    isBusy.value = false;
  }
};

const onLoad = async (): Promise<void> => {
  await onRefresh();
  if (!scripts.value.length) return;
  await onSelect(scripts.value[0]);
};

const onCreate = (): void => {
  name.value = '';
  source.value = '';
  savedSource.value = '';
  savedName.value = '';
  result.value = null;
  nextTick(() => editorRef.value?.focus());
};

const onCompile = (): CompileResult | null => {
  if (!manifest.value) return null;
  const compiled = compile(source.value, { manifest: manifest.value });
  result.value = compiled;
  return compiled;
};

const onSave = async (): Promise<void> => {
  if (!name.value.trim() || isBusy.value) return;
  const compiled = onCompile();
  if (!compiled?.ok || !compiled.bytecode) return;
  isBusy.value = true;
  try {
    const id = requestId();
    const status = waitFor(id);
    await uploadBytecode(name.value, compiled.bytecode, id, false);
    assertOk(await status);
    savedSource.value = source.value;
    savedName.value = name.value;
    await onRefresh();
  } catch (error) {
    console.warn(error);
  } finally {
    isBusy.value = false;
  }
};

const onReload = (): void => void onLoad();
const onRunShortcut = (): void => void onToggleRun({ name: name.value, state: 0 });
const onStopAll = (): void => { void sendScript(SCRIPTACT.value.STOP_ALL ?? 3); };
const onToggleRun = async (script: IScriptListItem): Promise<void> => {
  const isActive = Boolean((script.state & 1) !== 0);
  try {
    assertOk(await sendScript(isActive ? SCRIPTACT.value.STOP ?? 2 : SCRIPTACT.value.RUN ?? 1, script.name));
    ranName.value = script.name;
  } catch (error) {
    console.warn(error);
  }
};
const onDownload = (): void => {
  if (!source.value.trim()) return;
  downloadBlob(source.value, `${name.value || 'script'}.js`, 'text/javascript');
};

const scriptNameFromFile = (fileName: string): string =>
  fileName.replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 32) || 'script';

const onImportFile = async (event: Event): Promise<void> => {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const text = await file.text();
  if (!text.trim()) return;
  name.value = scriptNameFromFile(file.name);
  source.value = text;
  savedSource.value = '';
  savedName.value = '';
  onCompile();
  nextTick(() => editorRef.value?.focus());
};

const onRenameSave = (value: string): void => {
  name.value = value;
  isRenameOpen.value = false;
  nextTick(() => editorRef.value?.focus());
};

const onConfirmDelete = async (): Promise<void> => {
  if (!deleteTarget.value) return;
  try {
    assertOk(await sendScript(SCRIPTACT.value.REMOVE ?? 4, deleteTarget.value));
    deleteTarget.value = null;
    await onRefresh();
  } catch (error) {
    console.warn(error);
  }
};

let initializing = false;
const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const initialize = async (): Promise<void> => {
  if (!recordId.value || initializing) return;
  initializing = true;
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await loadCapabilities();
        await loadList();
        if (scripts.value.length) await onSelect(scripts.value[0]);
        else onCreate();
        return;
      } catch (error) {
        console.warn('Script initialization attempt failed:', error);
        await delay(900);
      }
    }
  } finally {
    initializing = false;
    isLoading.value = false;
  }
};

watch(recordId, id => { if (id) void initialize(); }, { immediate: true });

const breadcrumbs = computed(() => [
  { name: t('common.devices'), path: '/device/list/' },
  { name: deviceName.value, path: `/device/${encodeURIComponent(ip.value)}/` },
  { name: t('deviceMenu.script') },
]);
</script>
