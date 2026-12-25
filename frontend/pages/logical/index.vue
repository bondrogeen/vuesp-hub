<template>
  <div>
    <div class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1>{{ t('logical.title') }}</h1>
        <p class="mt-2 max-w-2xl text-sm text-gray-dark-25 dark:text-gray-main">{{ t('logical.subtitle') }}</p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <VButton color="blue" :loading="isSyncing" :disabled="isSyncing" @click="syncVuesp">
          <VIcon name="search" class="mr-1 size-4" />
          {{ isSyncing ? t('logical.syncing') : t('logical.findVuesp') }}
        </VButton>
        <VButton
          type="icon"
          color="gray"
          :loading="isRefreshing"
          :disabled="isRefreshing"
          :title="t('logical.refresh')"
          :aria-label="t('logical.refresh')"
          @click="refresh"
        >
          <VIcon name="refresh" class="size-4" />
        </VButton>
        <VButton color="blue" variant="outline" @click="openCreate">
          <VIcon name="add" class="mr-1 size-4" />
          {{ t('logical.addDevice') }}
        </VButton>
      </div>
    </div>

    <VAlert v-if="errorMessage" variant="error" :title="errorMessage" class="mb-4" />
    <VAlert v-if="rawErrorMessage" variant="warning" :title="rawErrorMessage" class="mb-4" />

    <div v-if="isLoading" class="py-12 text-center text-sm text-gray-dark-25 dark:text-gray-main">
      {{ t('logical.loading') }}
    </div>

    <VCard v-else-if="!devices.length && !errorMessage" variant="glass" padding="lg">
      <VEmptyState :title="t('logical.emptyTitle')" :description="t('logical.emptyHint')" icon="bulb" />
    </VCard>

    <div v-else-if="devices.length" class="space-y-6">
      <section v-for="group in groups" :key="group.key">
        <header class="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ groupLabel(group) }}</h2>
          <span class="text-xs text-gray-dark-25 dark:text-gray-main">
            {{ t('logical.devicesCount', { count: group.devices.length }) }}
          </span>
        </header>

        <div class="grid grid-cols-1 gap-4 xl:grid-cols-2">
          <LogicalDeviceCard
            v-for="device in group.devices"
            :key="device.logicalId"
            :device="device"
            :busy-capability-key="actionBusy?.logicalId === device.logicalId ? actionBusy.capabilityKey : undefined"
            :is-expose-busy="exposeBusyId === device.logicalId"
            @edit="openEdit"
            @remove="requestRemove"
            @expose="onExposeChange"
            @action="onDeviceAction"
          />
        </div>
      </section>
    </div>

    <DialogLogicalDevice
      v-if="editorOpen"
      :key="editorLogicalId ?? 'new'"
      :device="editorDevice"
      :raw-devices="rawDevices"
      :is-saving="isSaving"
      :save-error="saveError"
      @close="closeEditor"
      @save="onSaveDevice"
      @remove="onRemoveFromEditor"
      @tested="onTested"
    />

    <VDialog v-if="deleteTarget" :title="t('logical.deleteTitle')" size="sm" @close="closeDelete">
      <p class="text-sm leading-relaxed text-gray-dark-25 dark:text-gray-light-10">
        {{ t('logical.deleteConfirm', { name: deleteTarget.name }) }}
      </p>
      <VAlert v-if="deleteError" variant="error" :title="deleteError" class="mt-4" />
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isDeleting" @click="closeDelete">{{ t('common.cancel') }}</VButton>
        <VButton color="red" :loading="isDeleting" :disabled="isDeleting" @click="confirmDelete">{{ t('logical.remove') }}</VButton>
      </div>
    </VDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VDialog, VEmptyState, VIcon } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';

import DialogLogicalDevice from '@/components/logical/DialogLogicalDevice.vue';
import LogicalDeviceCard from '@/components/logical/LogicalDeviceCard.vue';
import { api } from '@/utils/helpers.ts';
import { createLogicalUuid, groupLogicalDevices, toLogicalDevicePayload } from '@/utils/logical.ts';
import type {
  ILogicalActionResult,
  ILogicalCapability,
  ILogicalDevice,
  ILogicalDeviceGroup,
  ILogicalDeviceResponse,
  ILogicalDevicesResponse,
  ILogicalDeviceView,
  ILogicalRawDevice,
  ILogicalRawResponse,
  ILogicalSyncResponse,
} from '@/types';

const POLL_INTERVAL_MS = 2_000;

const { t } = useI18n();
const toast = useToast();

const devices = ref<ILogicalDeviceView[]>([]);
const rawDevices = ref<ILogicalRawDevice[]>([]);
const isLoading = ref(true);
const isRefreshing = ref(false);
const isSyncing = ref(false);
const isDeleting = ref(false);
const isSaving = ref(false);
const errorMessage = ref('');
const rawErrorMessage = ref('');
const deleteError = ref('');
const saveError = ref('');
const deleteTarget = ref<ILogicalDeviceView | null>(null);
const actionBusy = ref<{ logicalId: string; capabilityKey: string } | null>(null);
const exposeBusyId = ref('');

const editorOpen = ref(false);
const editorLogicalId = ref<string | null>(null);

let activeWrites = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let isUnmounted = false;

const groups = computed<ILogicalDeviceGroup[]>(() => groupLogicalDevices(devices.value));

const editorDevice = computed<ILogicalDeviceView | null>(() => {
  if (!editorLogicalId.value) return null;
  return devices.value.find(device => device.logicalId === editorLogicalId.value) ?? null;
});

const groupLabel = (group: ILogicalDeviceGroup): string => group.parentName || t('logical.ungrouped');

const beginWrite = (): void => {
  activeWrites += 1;
};

const endWrite = (): void => {
  activeWrites = Math.max(0, activeWrites - 1);
};

const extractError = (cause: unknown, fallback: string): string => {
  if (cause instanceof Error) {
    const message = cause.message || fallback;
    if (/403|forbidden|access denied|доступ запрещён/i.test(message)) return t('logical.errors.forbidden');
    return message;
  }
  return fallback;
};

const requestDevices = async (): Promise<void> => {
  const response = await api.get<ILogicalDevicesResponse>('/logical/devices');
  if (Array.isArray(response?.devices)) devices.value = response.devices;
};

const requestRaw = async (): Promise<void> => {
  const response = await api.get<ILogicalRawResponse>('/logical/raw');
  if (Array.isArray(response?.devices)) rawDevices.value = response.devices;
};

const loadInitial = async (): Promise<void> => {
  isLoading.value = true;
  errorMessage.value = '';
  rawErrorMessage.value = '';

  const [devicesResult, rawResult] = await Promise.allSettled([requestDevices(), requestRaw()]);
  if (devicesResult.status === 'rejected') {
    errorMessage.value = extractError(devicesResult.reason, t('logical.errors.load'));
  }
  if (rawResult.status === 'rejected') {
    rawErrorMessage.value = extractError(rawResult.reason, t('logical.errors.loadRaw'));
  }
  isLoading.value = false;
};

const refresh = async (): Promise<void> => {
  if (isRefreshing.value) return;
  isRefreshing.value = true;
  errorMessage.value = '';
  rawErrorMessage.value = '';

  const [devicesResult, rawResult] = await Promise.allSettled([requestDevices(), requestRaw()]);
  if (devicesResult.status === 'rejected') {
    errorMessage.value = extractError(devicesResult.reason, t('logical.errors.load'));
  }
  if (rawResult.status === 'rejected') {
    rawErrorMessage.value = extractError(rawResult.reason, t('logical.errors.loadRaw'));
  }
  isRefreshing.value = false;
};

const pollDevices = async (): Promise<void> => {
  if (isLoading.value || isRefreshing.value || isSyncing.value || isSaving.value || isDeleting.value || activeWrites > 0) {
    return;
  }
  try {
    await requestDevices();
  } catch {
    // Keep the last known snapshot while the hub reconnects; the next poll retries.
  }
};

const applyDevice = (updated: ILogicalDeviceView): void => {
  let found = false;
  const next = devices.value.map(device => {
    if (device.logicalId !== updated.logicalId) return device;
    found = true;
    return { ...device, ...updated };
  });
  devices.value = found ? next : [...devices.value, updated];
};

const syncVuesp = async (): Promise<void> => {
  if (isSyncing.value) return;
  isSyncing.value = true;
  errorMessage.value = '';
  beginWrite();

  try {
    const response = await api.post<ILogicalSyncResponse>('/logical/sync/vuesp');
    if (Array.isArray(response?.devices)) devices.value = response.devices;
    else await requestDevices().catch(() => undefined);
    const created = typeof response?.created === 'number' ? response.created : 0;
    toast.success(t('logical.syncDone', { count: created }));
    void requestRaw().catch(() => undefined);
  } catch (cause) {
    const message = extractError(cause, t('logical.errors.sync'));
    errorMessage.value = message;
    toast.error(message);
  } finally {
    endWrite();
    isSyncing.value = false;
  }
};

const notifyActionFailure = (result: ILogicalActionResult): void => {
  if (!result) return;
  if (result.status === 'confirmed' || result.status === 'accepted') return;
  const message = result.error?.message || t(`logical.actionStatus.${result.status}`);
  if (result.status === 'partial') toast.warning(message);
  else toast.error(message);
};

const onDeviceAction = async (
  device: ILogicalDeviceView,
  capability: ILogicalCapability,
  value: boolean,
): Promise<void> => {
  if (actionBusy.value) return;
  actionBusy.value = { logicalId: device.logicalId, capabilityKey: capability.key };
  beginWrite();

  try {
    const result = await api.post<ILogicalActionResult>('/logical/actions', {
      body: JSON.stringify({
        logicalId: device.logicalId,
        capability: capability.key,
        value,
        requestId: createLogicalUuid(),
      }),
    });
    notifyActionFailure(result);
    await requestDevices().catch(() => undefined);
  } catch (cause) {
    const message = extractError(cause, t('logical.errors.action'));
    errorMessage.value = message;
    toast.error(message);
  } finally {
    endWrite();
    actionBusy.value = null;
  }
};

const onExposeChange = async (device: ILogicalDeviceView, value: boolean): Promise<void> => {
  if (exposeBusyId.value) return;
  exposeBusyId.value = device.logicalId;
  beginWrite();

  try {
    const payload = toLogicalDevicePayload(device);
    payload.expose = { ...payload.expose, ha: value };
    const response = await api.put<ILogicalDeviceResponse>(
      `/logical/devices/${encodeURIComponent(device.logicalId)}`,
      { body: JSON.stringify(payload) },
    );
    if (response?.device) applyDevice(response.device);
    else devices.value = devices.value.map(item =>
      item.logicalId === device.logicalId ? { ...item, expose: { ...item.expose, ha: value } } : item,
    );
  } catch (cause) {
    const message = extractError(cause, t('logical.errors.save'));
    errorMessage.value = message;
    toast.error(message);
  } finally {
    endWrite();
    exposeBusyId.value = '';
  }
};

const openCreate = (): void => {
  saveError.value = '';
  editorLogicalId.value = null;
  editorOpen.value = true;
};

const openEdit = (device: ILogicalDeviceView): void => {
  saveError.value = '';
  editorLogicalId.value = device.logicalId;
  editorOpen.value = true;
};

const closeEditor = (): void => {
  if (isSaving.value) return;
  editorOpen.value = false;
  editorLogicalId.value = null;
  saveError.value = '';
};

const onSaveDevice = async (payload: ILogicalDevice, isCreate: boolean): Promise<void> => {
  if (isSaving.value) return;
  isSaving.value = true;
  saveError.value = '';
  beginWrite();

  try {
    const response = isCreate
      ? await api.post<ILogicalDeviceResponse>('/logical/devices', { body: JSON.stringify(payload) })
      : await api.put<ILogicalDeviceResponse>(
          `/logical/devices/${encodeURIComponent(payload.logicalId)}`,
          { body: JSON.stringify(payload) },
        );
    if (response?.device) applyDevice(response.device);
    else await requestDevices().catch(() => undefined);
    editorOpen.value = false;
    editorLogicalId.value = null;
    toast.success(isCreate ? t('logical.created', { name: payload.name }) : t('logical.saved', { name: payload.name }));
  } catch (cause) {
    saveError.value = extractError(cause, t('logical.errors.save'));
  } finally {
    endWrite();
    isSaving.value = false;
  }
};

const requestRemove = (device: ILogicalDeviceView): void => {
  deleteError.value = '';
  deleteTarget.value = device;
};

const onRemoveFromEditor = (device: ILogicalDeviceView): void => {
  editorOpen.value = false;
  editorLogicalId.value = null;
  requestRemove(device);
};

const closeDelete = (): void => {
  if (isDeleting.value) return;
  deleteTarget.value = null;
  deleteError.value = '';
};

const confirmDelete = async (): Promise<void> => {
  const target = deleteTarget.value;
  if (!target || isDeleting.value) return;
  isDeleting.value = true;
  deleteError.value = '';
  beginWrite();

  try {
    await api.delete<void>(`/logical/devices/${encodeURIComponent(target.logicalId)}`);
    devices.value = devices.value.filter(device => device.logicalId !== target.logicalId);
    deleteTarget.value = null;
    toast.success(t('logical.removed', { name: target.name }));
  } catch (cause) {
    deleteError.value = extractError(cause, t('logical.errors.remove'));
  } finally {
    endWrite();
    isDeleting.value = false;
  }
};

const onTested = (): void => {
  void requestDevices().catch(() => undefined);
};

onMounted(() => {
  void loadInitial().finally(() => {
    if (isUnmounted || pollTimer !== null) return;
    pollTimer = setInterval(() => void pollDevices(), POLL_INTERVAL_MS);
  });
});

onBeforeUnmount(() => {
  isUnmounted = true;
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
});
</script>
