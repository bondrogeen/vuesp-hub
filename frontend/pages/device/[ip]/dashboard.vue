<template>
  <main class="flex-auto max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div class="mb-6">
      <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ deviceName }}</h1>
      <p class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('common.dashboard') }}</p>
    </div>

    <DeviceDashboard v-if="device" :device="device" />

    <VCard v-else :title="t('common.dashboard')">
      <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('dashboard.empty') }}</p>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { BlockBreadcrumb as VBreadcrumb, VCard } from 'vuesp-components/components';

import DeviceDashboard from '@/components/device/DeviceDashboard.vue';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import type { IDeviceListItem } from '@/types';

const route = useRoute();
const { t } = useI18n();
const store = useWebSocketStore();
const { list, serviceRunning } = storeToRefs(store);

const ip = computed(() => decodeURIComponent(String((route.params as { ip?: string }).ip ?? '')));
const device = computed<IDeviceListItem | undefined>(() => list.value.find(item => item.ip === ip.value));
const deviceName = computed(() => device.value?.name ?? ip.value);

const requestState = (): void => {
  if (!serviceRunning.value) return;
  store.sendDevice({ ip: ip.value, comm: 'INFO' });
  store.sendDevice({ ip: ip.value, comm: 'DEVICE' });
  store.sendDevice({ ip: ip.value, comm: 'PORT', data: { gpio: 0, command: 3 } });
};

onMounted(requestState);

const breadcrumbs = computed(() => [
  { name: t('common.devices'), path: '/device/list/' },
  { name: deviceName.value, path: `/device/${encodeURIComponent(ip.value)}/` },
  { name: t('common.dashboard') },
]);
</script>
