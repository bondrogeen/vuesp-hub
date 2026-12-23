<template>
  <main class="flex-auto w-full max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="[{ name: t('common.home'), path: '/' }, { name: t('common.informers') }]" class="mb-6" />

    <div class="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
      <div>
        <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ t('informers.title') }}</h1>
        <p class="mt-2 max-w-2xl text-sm text-gray-dark-25 dark:text-gray-main">{{ t('informers.subtitle') }}</p>
      </div>

      <div class="flex items-center gap-2">
        <VButton
          type="icon"
          color="blue"
          :loading="isScanning"
          :disabled="isScanning"
          :title="isScanning ? t('informers.scanning') : t('informers.scan')"
          :aria-label="isScanning ? t('informers.scanning') : t('informers.scan')"
          @click="scanNetwork"
        >
          <VIcon name="search" class="size-4" />
        </VButton>
      </div>
    </div>

    <div v-if="errorMessage" role="alert" class="mb-4 rounded-md border border-red-400/50 bg-red-50/80 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200">
      {{ errorMessage }}
    </div>

    <VCard v-if="hasScanned" :title="t('informers.discovered')" class="mb-6">
      <p v-if="!foundPhones.length" class="py-4 text-center text-sm text-gray-dark-25 dark:text-gray-main">
        {{ t('informers.noDiscovered') }}
      </p>

      <ul v-else class="divide-y divide-gray-light-10 dark:divide-gray-dark-30">
        <li v-for="phone in foundPhones" :key="phone.deviceId" class="flex flex-col gap-4 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
          <div class="min-w-0">
            <p class="truncate font-medium text-gray-dark-40 dark:text-white">{{ phone.name }}</p>
            <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-gray-dark-25 dark:text-gray-main">
              <span>{{ phone.ip }}</span>
              <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
              <span v-if="!isKnownPhone(phone)" class="text-amber-700 dark:text-amber-300">{{ t('informers.awaiting') }}</span>
            </p>
          </div>

          <VButton v-if="isKnownPhone(phone)" color="blue" class="shrink-0" :to="informerPath(phone.deviceId)">
            {{ t('informers.settings') }}
          </VButton>
        </li>
      </ul>
    </VCard>

    <div v-if="isLoading && !informers.length" class="py-12 text-center text-sm text-gray-dark-25 dark:text-gray-main">
      {{ t('common.refreshing') }}
    </div>

    <VCard v-else-if="!informers.length" :title="t('informers.emptyTitle')">
      <p class="py-4 text-center text-sm text-gray-dark-25 dark:text-gray-main">{{ t('informers.emptyHint') }}</p>
    </VCard>

    <section v-else class="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      <VCard v-for="device in informers" :key="device.deviceId" :title="device.name">
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-dark-25 dark:text-gray-main">
            <span class="inline-flex items-center gap-2 font-medium" :class="device.online ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'">
              <span class="h-2 w-2 rounded-full" :class="device.online ? 'bg-emerald-500' : 'bg-red-500'" />
              {{ device.online ? t('common.online') : t('common.offline') }}
            </span>
            <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
            <span>{{ device.ip }}</span>
            <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
            <span>{{ t('informers.entities', { count: device.entities.length }) }}</span>
          </div>
          <p class="break-all font-mono text-xs text-gray-main">{{ device.deviceId }}</p>
        </div>

        <template #footer>
          <div class="flex justify-end">
            <VButton color="blue" :to="informerPath(device.deviceId)">{{ t('informers.settings') }}</VButton>
          </div>
        </template>
      </VCard>
    </section>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { BlockBreadcrumb as VBreadcrumb, VButton, VCard, VIcon } from 'vuesp-components/components';

import { PHONE_DEVICE_PREFIX } from '@root/shared/phone.ts';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import { api } from '@/utils/helpers.ts';
import type { IDiscoveredDevice, IDiscoveredPhone, IObjectDevice, IObjectsSnapshot } from '@/types';

const { t } = useI18n();
const webSocketStore = useWebSocketStore();
const { objectDevices } = storeToRefs(webSocketStore);

const isLoading = ref(false);
const isScanning = ref(false);
const hasScanned = ref(false);
const errorMessage = ref('');
const foundPhones = ref<IDiscoveredPhone[]>([]);

const informers = computed<IObjectDevice[]>(() =>
  Object.values(objectDevices.value)
    .filter(device => device.deviceId.startsWith(PHONE_DEVICE_PREFIX))
    .sort((first, second) => first.name.localeCompare(second.name)),
);

const informerPath = (deviceId: string): string => `/device/informers/${encodeURIComponent(deviceId)}/`;

const isDiscoveredPhone = (device: IDiscoveredDevice | IDiscoveredPhone): device is IDiscoveredPhone =>
  'kind' in device && device.kind === 'phone';

const isKnownPhone = (phone: IDiscoveredPhone): boolean => Boolean(objectDevices.value[phone.deviceId]);

const load = async (): Promise<void> => {
  isLoading.value = true;
  errorMessage.value = '';
  try {
    const response = await api.get<IObjectsSnapshot>('/objects');
    webSocketStore.setObjectDevices(response.devices);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('objects.loadError');
  } finally {
    isLoading.value = false;
  }
};

const scanNetwork = async (): Promise<void> => {
  isScanning.value = true;
  hasScanned.value = true;
  errorMessage.value = '';
  try {
    const scanned = await api.get<Array<IDiscoveredDevice | IDiscoveredPhone>>('/device/scan/');
    foundPhones.value = scanned.filter(isDiscoveredPhone);
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('devices.errors.scan');
  } finally {
    isScanning.value = false;
  }
};

onMounted(() => {
  webSocketStore.connect();
  if (!Object.keys(objectDevices.value).length) void load();
});
</script>
