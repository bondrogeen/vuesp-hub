<template>
  <div>
    <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1>{{ t('logical.title') }}</h1>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <VButton size="sm" color="blue" :loading="isSyncing" :disabled="isSyncing" @click="syncVuesp">
          <VIcon name="search" class="mr-1 size-4" />
          {{ isSyncing ? t('logical.syncing') : t('logical.findVuesp') }}
        </VButton>
        <VButton
          type="icon"
          size="sm"
          color="gray"
          :loading="isRefreshing"
          :disabled="isRefreshing"
          :title="t('logical.refresh')"
          :aria-label="t('logical.refresh')"
          @click="refresh"
        >
          <VIcon name="refresh" class="size-4" />
        </VButton>
        <VButton size="sm" color="blue" variant="outline" @click="openCreate">
          <VIcon name="add" class="mr-1 size-4" />
          {{ t('logical.addDevice') }}
        </VButton>
      </div>
    </div>

    <VAlert v-if="errorMessage" variant="error" :title="errorMessage" class="mb-3" />
    <VAlert v-if="rawErrorMessage" variant="warning" :title="rawErrorMessage" class="mb-3" />

    <div v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-25 dark:text-gray-main">
      {{ t('logical.loading') }}
    </div>

    <template v-else>
      <div v-if="isCreating" class="mb-3">
        <LogicalDeviceDetail
          key="new"
          :device="null"
          :is-create="true"
          :raw-devices="rawDevices"
          :is-saving="isSaving"
          :is-deleting="isDeleting"
          :save-error="saveError"
          @close="closeDetail"
          @save="onSaveDevice"
        />
      </div>

      <div v-if="devices.length">
        <div class="mb-2 flex flex-wrap items-end gap-2 sm:flex-nowrap">
          <VTextField
            v-model="searchQuery"
            size="sm"
            icon="search"
            hide-message
            class="min-w-0 flex-1"
            :label="t('logical.searchLabel')"
            :placeholder="t('logical.searchPlaceholder')"
          />
          <VSelect
            :model-value="sourceFilterLabel"
            size="sm"
            :items="sourceFilterOptions"
            hide-message
            class="w-full sm:w-48"
            :label="t('logical.filters.source')"
            @change="onSourceFilterChange"
          />
          <VSelect
            v-if="hasAreaFilter"
            :model-value="areaFilterLabel"
            size="sm"
            :items="areaFilterOptions"
            hide-message
            class="w-full sm:w-48"
            :label="t('logical.filters.area')"
            @change="onAreaFilterChange"
          />
          <VButton
            v-if="hasActiveFilters"
            type="icon"
            size="sm"
            color="gray"
            variant="outline"
            :title="t('logical.filters.reset')"
            :aria-label="t('logical.filters.reset')"
            @click="resetFilters"
          >
            <VIcon name="close" class="size-4" />
          </VButton>
        </div>

        <LogicalDeviceList
          v-if="groups.length"
          :groups="groups"
          :expanded-id="expandedLogicalId"
          :action-busy="actionBusy"
          @toggle="onToggleDevice"
          @select="onSelectDevice"
          @action="onDeviceAction"
        >
          <template #details="{ device }">
            <LogicalDeviceDetail
              :key="device.logicalId"
              :device="device"
              :is-create="false"
              :raw-devices="rawDevices"
              :is-saving="isSaving"
              :is-deleting="isDeleting"
              :save-error="saveError"
              :embedded="true"
              @close="closeDetail"
              @save="onSaveDevice"
              @remove="requestRemove"
            />
          </template>
        </LogicalDeviceList>

        <VCard v-else variant="glass" padding="lg">
          <VEmptyState :title="t('logical.filterEmptyTitle')" :description="t('logical.filterEmptyHint')" icon="filter" />
        </VCard>
      </div>

      <VCard v-else-if="!isCreating && !errorMessage" variant="glass" padding="lg">
        <VEmptyState :title="t('logical.emptyTitle')" :description="t('logical.emptyHint')" icon="bulb" />
      </VCard>
    </template>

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
import { VAlert, VButton, VCard, VDialog, VEmptyState, VIcon, VSelect, VTextField } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';

import LogicalDeviceDetail from '@/components/logical/LogicalDeviceDetail.vue';
import LogicalDeviceList from '@/components/logical/LogicalDeviceList.vue';
import { api } from '@/utils/helpers.ts';
import {
  createLogicalUuid,
  groupLogicalDevices,
  matchesLogicalDeviceSearch,
} from '@/utils/logical.ts';
import type {
  ILogicalActionResult,
  ILogicalActionBusy,
  ILogicalCapability,
  ILogicalDevice,
  ILogicalDeviceGroup,
  ILogicalDeviceResponse,
  ILogicalDevicesResponse,
  ILogicalDeviceView,
  ILogicalRawDevice,
  ILogicalRawResponse,
  ILogicalSyncResponse,
  ISelectOption,
  TLogicalSourceFilter,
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
const actionBusy = ref<ILogicalActionBusy | null>(null);

const expandedLogicalId = ref<string | null>(null);
const isCreating = ref(false);

const searchQuery = ref('');
const sourceFilter = ref<TLogicalSourceFilter>('all');
const areaFilter = ref('all');

let activeWrites = 0;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let isUnmounted = false;

const sourceFilterOptions = computed<ISelectOption<TLogicalSourceFilter>[]>(() => [
  { name: t('logical.filters.allSources'), value: 'all' },
  { name: t('logical.source.vuesp'), value: 'vuesp' },
  { name: t('logical.source.manual'), value: 'manual' },
]);

const sourceFilterLabel = computed(() =>
  sourceFilterOptions.value.find(option => option.value === sourceFilter.value)?.name ?? '',
);

const areas = computed<string[]>(() =>
  [...new Set(
    devices.value
      .map(device => device.area?.trim())
      .filter((area): area is string => Boolean(area)),
  )].sort((left, right) => left.localeCompare(right)),
);

const hasAreaFilter = computed(() => areas.value.length > 0);

const areaFilterOptions = computed<ISelectOption<string>[]>(() => [
  { name: t('logical.filters.allAreas'), value: 'all' },
  ...areas.value.map(area => ({ name: area, value: area })),
]);

const areaFilterLabel = computed(() =>
  areaFilterOptions.value.find(option => option.value === areaFilter.value)?.name ?? '',
);

const hasActiveFilters = computed(
  () => searchQuery.value.trim().length > 0 || sourceFilter.value !== 'all' || areaFilter.value !== 'all',
);

const filteredDevices = computed(() =>
  devices.value.filter(device => {
    const source = device.source ?? 'manual';
    if (sourceFilter.value !== 'all' && source !== sourceFilter.value) return false;
    if (areaFilter.value !== 'all' && (device.area?.trim() ?? '') !== areaFilter.value) return false;
    return matchesLogicalDeviceSearch(device, searchQuery.value);
  }),
);

const groups = computed<ILogicalDeviceGroup[]>(() => groupLogicalDevices(filteredDevices.value));

const onSourceFilterChange = (item: ISelectOption<TLogicalSourceFilter>): void => {
  sourceFilter.value = item.value;
};

const onAreaFilterChange = (item: ISelectOption<string>): void => {
  areaFilter.value = item.value;
};

const resetFilters = (): void => {
  searchQuery.value = '';
  sourceFilter.value = 'all';
  areaFilter.value = 'all';
};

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

const runAction = async (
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
    if (result && result.status !== 'confirmed' && result.status !== 'accepted') {
      const message = result.error?.message || t(`logical.actionStatus.${result.status}`);
      if (result.status === 'partial') toast.warning(message);
      else toast.error(message);
    }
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

const onDeviceAction = (device: ILogicalDeviceView, capability: ILogicalCapability, value: boolean): void => {
  void runAction(device, capability, value);
};

const onToggleDevice = (device: ILogicalDeviceView): void => {
  saveError.value = '';
  isCreating.value = false;
  expandedLogicalId.value = expandedLogicalId.value === device.logicalId ? null : device.logicalId;
};

const onSelectDevice = (device: ILogicalDeviceView): void => {
  onToggleDevice(device);
};

const openCreate = (): void => {
  saveError.value = '';
  expandedLogicalId.value = null;
  isCreating.value = true;
};

const closeDetail = (): void => {
  if (isSaving.value) return;
  expandedLogicalId.value = null;
  isCreating.value = false;
  saveError.value = '';
};

const onSaveDevice = async (payload: ILogicalDevice, isCreateMode: boolean): Promise<void> => {
  if (isSaving.value) return;
  isSaving.value = true;
  saveError.value = '';
  beginWrite();

  try {
    const response = isCreateMode
      ? await api.post<ILogicalDeviceResponse>('/logical/devices', { body: JSON.stringify(payload) })
      : await api.put<ILogicalDeviceResponse>(
          `/logical/devices/${encodeURIComponent(payload.logicalId)}`,
          { body: JSON.stringify(payload) },
        );
    if (response?.device) applyDevice(response.device);
    else await requestDevices().catch(() => undefined);
    if (isCreateMode) {
      isCreating.value = false;
      expandedLogicalId.value = null;
    } else {
      expandedLogicalId.value = response?.device?.logicalId ?? payload.logicalId;
    }
    toast.success(isCreateMode ? t('logical.created', { name: payload.name }) : t('logical.saved', { name: payload.name }));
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
    if (expandedLogicalId.value === target.logicalId) {
      expandedLogicalId.value = null;
      isCreating.value = false;
    }
    deleteTarget.value = null;
    toast.success(t('logical.removed', { name: target.name }));
  } catch (cause) {
    deleteError.value = extractError(cause, t('logical.errors.remove'));
  } finally {
    endWrite();
    isDeleting.value = false;
  }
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
