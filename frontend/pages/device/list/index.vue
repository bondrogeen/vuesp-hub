<template>
  <main class="flex-auto w-full max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="[{ name: t('common.home'), path: '/' }, { name: t('common.vuespDevices') }]" class="mb-6" />

    <div class="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ t('devices.title') }}</h1>
        <p class="mt-2 max-w-2xl text-sm text-gray-dark-25 dark:text-gray-main">{{ t('devices.subtitle') }}</p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <span class="glass-inset inline-flex items-center gap-2 rounded-full px-3 py-2 text-xs font-medium text-gray-dark-25 dark:text-gray-light-10">
          <span class="h-2 w-2 rounded-full" :class="serviceRunning ? 'bg-emerald-500' : 'bg-red-500'"></span>
          {{ serviceRunning ? t('common.serviceRunning') : t('common.serviceStopped') }}
        </span>

        <VButton
          type="icon"
          color="blue"
          :loading="isScanning"
          :disabled="isScanning"
          :title="isScanning ? t('devices.scanning') : t('devices.scanNetwork')"
          :aria-label="isScanning ? t('devices.scanning') : t('devices.scanNetwork')"
          @click="scanDevices"
        >
          <VIcon name="search" class="size-4" />
        </VButton>

        <VButton
          type="icon"
          color="gray"
          :disabled="!serviceRunning"
          :title="t('devices.restartService')"
          :aria-label="t('devices.restartService')"
          @click="restartService"
        >
          <VIcon name="refresh" class="size-4" />
        </VButton>
      </div>
    </div>

    <div v-if="errorMessage" role="alert" class="mb-4 rounded-md border border-red-400/50 bg-red-50/80 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200">
      {{ errorMessage }}
    </div>
    <div v-if="successMessage" role="status" class="mb-4 rounded-md border border-emerald-400/50 bg-emerald-50/80 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-950/30 dark:text-emerald-200">
      {{ successMessage }}
    </div>

    <VCard variant="glass" padding="none">
      <div class="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-gray-light-10/70 px-4 py-3 dark:border-white/10">
        <div class="flex items-center gap-2">
          <span class="size-2 rounded-full bg-cyan-main" />
          <span class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('devices.total', { count: totalCount }) }}</span>
        </div>
        <span v-if="hasScanned && !foundDevices.length" class="ml-auto text-xs text-gray-dark-25 dark:text-gray-main">
          {{ t('devices.noNewDevices') }}
        </span>
      </div>

      <VExpandableList
        :items="listItems"
        :item-key="getItemKey"
        :expandable="isItemExpandable"
        item-class="border-b border-gray-light-10/60 last:border-b-0 dark:border-white/5"
      >
        <template #row="{ item }">
          <div v-if="item.kind === 'registered'" class="flex items-center gap-3 px-4 py-4">
            <span class="size-2 shrink-0 rounded-full" :class="getStatus(item.device, devices)" />

            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <a
                  v-if="item.device.ip"
                  :href="getDeviceWebUrl(item.device.ip, item.device.port)"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="getDeviceWebUrl(item.device.ip, item.device.port)"
                  class="truncate font-medium text-gray-dark-40 transition-colors hover:text-cyan-main hover:underline dark:text-white"
                >
                  {{ item.device.name }}
                </a>
                <span v-else class="truncate font-medium text-gray-dark-40 dark:text-white">{{ item.device.name }}</span>
              </div>
              <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-dark-25 dark:text-gray-main">
                <a
                  v-if="item.device.ip"
                  :href="getDeviceWebUrl(item.device.ip, item.device.port)"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="getDeviceWebUrl(item.device.ip, item.device.port)"
                  class="truncate transition-colors hover:text-cyan-main hover:underline"
                >
                  {{ item.device.ip }}
                </a>
                <span v-else class="truncate">—</span>
                <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
                <span class="truncate">{{ t('devices.deviceId', { id: item.device.deviceId }) }}</span>
                <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
                <span class="truncate">{{ getKindLabel(item.device.kind) }}</span>
                <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
                <span class="truncate">{{ t('devices.port', { port: item.device.port }) }}</span>
              </p>
            </div>

            <div class="flex shrink-0 items-center justify-end">
              <VDropdown left="unset" right="0" top="0">
                <template #activator="{ on }">
                  <VButton
                    type="icon"
                    color="gray"
                    class="flex"
                    :title="t('devices.actions')"
                    :aria-label="t('devices.actions')"
                    @click.stop="on.click($event)"
                  >
                    <VIcon name="more" class="size-5" />
                  </VButton>
                </template>

                <VList :items="getListMenu()" @click="onMenu($event, item.device)" />
              </VDropdown>
            </div>
          </div>

          <div v-else class="flex items-center gap-3 px-4 py-4">
            <span class="size-2 shrink-0 rounded-full bg-amber-main" />

            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-2">
                <a
                  v-if="item.device.ip"
                  :href="getDiscoveredWebUrl(item.device)"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="getDiscoveredWebUrl(item.device)"
                  class="truncate font-medium text-gray-dark-40 transition-colors hover:text-cyan-main hover:underline dark:text-white"
                >
                  {{ item.device.name }}
                </a>
                <span v-else class="truncate font-medium text-gray-dark-40 dark:text-white">{{ item.device.name }}</span>
                <VBadge color="amber" variant="soft" size="sm">{{ t('devices.notAdded') }}</VBadge>
              </div>
              <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-dark-25 dark:text-gray-main">
                <a
                  v-if="item.device.ip"
                  :href="getDiscoveredWebUrl(item.device)"
                  target="_blank"
                  rel="noopener noreferrer"
                  :title="getDiscoveredWebUrl(item.device)"
                  class="truncate transition-colors hover:text-cyan-main hover:underline"
                >
                  {{ item.device.ip }}
                </a>
                <span v-else class="truncate">—</span>
                <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
                <span>{{ t('devices.deviceId', { id: item.device.deviceId }) }}</span>
                <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
                <span>{{ getKindLabel(item.device.kind) }}</span>
                <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
                <span>{{ t('devices.port', { port: item.device.port }) }}</span>
                <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
                <span>{{ t('devices.firmware', { version: formatFirmware(item.device.firmware) }) }}</span>
              </p>
              <p v-if="isLegacyIdRegistered(item.device)" class="mt-1 text-xs text-amber-700 dark:text-amber-300">
                {{ t('devices.legacyWarning') }}
              </p>
            </div>

            <div class="flex shrink-0 items-center justify-end">
              <VButton
                type="icon"
                color="blue"
                :title="t('devices.addToHub')"
                :aria-label="t('devices.addToHub')"
                @click="openAddDialog(item.device)"
              >
                <VIcon name="add" class="size-4" />
              </VButton>
            </div>
          </div>
        </template>

        <template #empty>
          <div class="px-4 py-10 text-center">
            <p v-if="isLoading" class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('common.refreshing') }}</p>
            <template v-else>
              <p class="text-sm font-medium text-gray-dark-40 dark:text-white">{{ t('devices.emptyTitle') }}</p>
              <p class="mt-1 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('devices.emptyHint') }}</p>
            </template>
          </div>
        </template>
      </VExpandableList>
    </VCard>

    <AppDialog v-if="selectedDevice" :title="t('devices.addDialogTitle')" size="sm" @close="selectedDevice = null">
      <DialogAddDevice :device="selectedDevice" @add="addDevice" />
    </AppDialog>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { BlockBreadcrumb as VBreadcrumb, VBadge, VButton, VCard, VDropdown, VExpandableList, VIcon, VList } from 'vuesp-components/components';

import AppDialog from '@/components/app/AppDialog.vue';
import DialogAddDevice from '@/components/device/DialogAddDevice.vue';
import { useAppStore } from '@/stores/AppStore';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import { api } from '@/utils/helpers.ts';
import { mergeDiscoveredDevices } from '@/utils/deviceDiscovery.ts';
import { getDeviceWebUrl } from '@/utils/deviceUrl.ts';
import type { TDeviceFormInput, TDeviceKind, TDeviceWithProtocol, IDiscoveredDevice } from '@/types';
import type { IDeviceListMenu, TDeviceListItem } from './types.ts';
import { DeviceListAction } from './types.ts';

const webSocketStore = useWebSocketStore();
const appStore = useAppStore();
const { t } = useI18n();
const { devices, serviceRunning, objectDevices } = storeToRefs(webSocketStore);

const registeredDevices = ref<TDeviceWithProtocol[]>([]);
const foundDevices = ref<IDiscoveredDevice[]>([]);
const selectedDevice = ref<Partial<TDeviceFormInput> | null>(null);
const isLoading = ref(false);
const isScanning = ref(false);
const hasScanned = ref(false);
const removingId = ref<number | null>(null);
const errorMessage = ref('');
const successMessage = ref('');

const formatFirmware = (version: number[]): string =>
  version.length && version.some(value => value !== 0) ? version.join('.') : t('common.unknown');

const isLegacyIdRegistered = (device: IDiscoveredDevice): boolean =>
  registeredDevices.value.some(saved =>
    saved.protocol !== 'phone'
    && saved.kind === device.kind
    && saved.port === device.port
    && String(saved.deviceId) === String(device.deviceId),
  );

const isPhoneRecord = (device: TDeviceWithProtocol): boolean => device.protocol === 'phone';

const getKindLabel = (kind: TDeviceKind): string => {
  if (kind === 'android') return t('devices.kindAndroid');
  if (kind === 'phone') return t('devices.kindPhone');
  return t('devices.kindEsp');
};

const getDiscoveredWebUrl = (device: IDiscoveredDevice): string =>
  getDeviceWebUrl(device.ip, device.port);

const getStatus = (device: TDeviceWithProtocol, states: Record<string, unknown>): string => {
  if (isPhoneRecord(device)) {
    const online = Boolean(objectDevices.value[String(device.deviceId)]?.online);
    return online ? 'bg-emerald-500' : 'bg-red-500';
  }
  const state = (states[device.uuid] ?? states[device.ip] ?? states[String(device.deviceId)]) as
    | { PING?: { delta?: number } }
    | undefined;
  const delta = typeof state?.PING?.delta === 'number' ? state.PING.delta : Number.POSITIVE_INFINITY;
  return delta > 5000 ? 'bg-red-500' : 'bg-emerald-500';
};

const isDiscoveredRegistered = (device: IDiscoveredDevice): boolean =>
  registeredDevices.value.some(saved =>
    saved.protocol !== 'phone'
    && saved.kind === device.kind
    && saved.port === device.port
    && (saved.ip === device.ip || String(saved.deviceId) === String(device.deviceId)),
  );

const listItems = computed<TDeviceListItem[]>(() => {
  return [
    ...registeredDevices.value.map(device => ({
      kind: 'registered' as const,
      key: `registered:${device.id}`,
      device,
    })),
    ...foundDevices.value
      .filter(device => !isDiscoveredRegistered(device))
      .map(device => ({
        kind: 'discovered' as const,
        key: `discovered:${device.kind}:${device.port}:${device.ip}`,
        device,
      })),
  ];
});

const totalCount = computed<number>(() => listItems.value.length);

const getItemKey = (item: TDeviceListItem): string => item.key;

const isItemExpandable = (): boolean => false;

const getListMenu = (): IDeviceListMenu[] => [
  { name: t('common.remove'), type: DeviceListAction.REMOVE },
];

const loadRegistry = async (): Promise<void> => {
  isLoading.value = true;
  errorMessage.value = '';
  try {
    registeredDevices.value = await api.get<TDeviceWithProtocol[]>('/device/');
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('devices.errors.load');
  } finally {
    isLoading.value = false;
  }
};

const scanDevices = async (): Promise<void> => {
  isScanning.value = true;
  hasScanned.value = true;
  errorMessage.value = '';
  successMessage.value = '';
  try {
    const scanned = await api.get<IDiscoveredDevice[]>('/device/scan/');
    foundDevices.value = mergeDiscoveredDevices(scanned, registeredDevices.value);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('devices.errors.scan');
  } finally {
    isScanning.value = false;
  }
};

const openAddDialog = (device: IDiscoveredDevice): void => {
  selectedDevice.value = { ...device };
  errorMessage.value = '';
};

const restartService = async (): Promise<void> => {
  try {
    if (serviceRunning.value) await webSocketStore.stopService();
    await webSocketStore.startService();
  } catch (error) {
    errorMessage.value = t('devices.errors.restart', { error: error instanceof Error ? error.message : String(error) });
  }
};

const addDevice = async (device: TDeviceFormInput): Promise<void> => {
  errorMessage.value = '';
  successMessage.value = '';
  try {
    const added = await api.post<TDeviceWithProtocol>('/device/', { body: JSON.stringify(device) });
    registeredDevices.value = [...registeredDevices.value, added];
    foundDevices.value = foundDevices.value.filter(found => !(
      found.kind === added.kind
      && found.port === added.port
      && (found.ip === added.ip || String(found.deviceId) === String(added.deviceId))
    ));
    selectedDevice.value = null;
    successMessage.value = t('devices.messages.added', { name: added.name });
    await restartService();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('devices.errors.add');
  }
};

const removeDevice = async (device: TDeviceWithProtocol): Promise<void> => {
  removingId.value = device.id;
  errorMessage.value = '';
  successMessage.value = '';
  try {
    await api.delete(`/device/${device.id}/`);
    registeredDevices.value = registeredDevices.value.filter(item => item.id !== device.id);
    successMessage.value = t('devices.messages.removed', { name: device.name });
    await restartService();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('devices.errors.remove');
  } finally {
    removingId.value = null;
  }
};

const confirmRemove = (device: TDeviceWithProtocol): void => {
  appStore.setDialog({
    value: true,
    title: t('devices.removeDialog.title'),
    message: t('devices.removeDialog.message', { name: device.name }),
    button: t('common.remove'),
    callback: () => void removeDevice(device),
  });
};

const onMenu = (event: IDeviceListMenu, device: TDeviceWithProtocol): void => {
  if (event.type === DeviceListAction.REMOVE && removingId.value === null) {
    confirmRemove(device);
  }
};

onMounted(async () => {
  webSocketStore.connect();
  await loadRegistry();
  webSocketStore.sendDeviceAll({ comm: 'INFO' });
});
</script>
