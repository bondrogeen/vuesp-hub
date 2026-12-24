<template>
  <div>
    <div class="mb-6">
      <h1>{{ t('dashboard.title') }}</h1>
    </div>

    <VCard v-if="!list.length" :title="t('dashboard.devices')" hover>
      <p class="text-gray-dark-25 dark:text-gray-main">{{ t('dashboard.empty') }}</p>
    </VCard>

    <template v-else>
      <DeviceDashboard v-for="device in list" :key="device.ip" :device="device" />
    </template>
  </div>
</template>

<script setup lang="ts">
import { onMounted, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { VCard } from 'vuesp-components/components';

import DeviceDashboard from '@/components/device/DeviceDashboard.vue';
import { useWebSocketStore } from '@/stores/WebSocketStore';

const { t } = useI18n();
const store = useWebSocketStore();
const { list, serviceRunning } = storeToRefs(store);

const hasTiles = (): boolean => list.value.some(device => (device.list?.length ?? 0) > 0);

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const refreshTiles = async (): Promise<void> => {
  if (!serviceRunning.value || hasTiles()) return;

  // Devices connect asynchronously, so the first device:list response may
  // arrive before their dashboard configurations are loaded.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await store.getList();
    } catch {
      // The store reports the error; the page still renders the empty state.
    }
    if (hasTiles()) return;
    if (attempt < 5) await delay(800);
  }
};

const requestState = (): void => {
  if (!serviceRunning.value) return;
  store.sendDeviceAll({ comm: 'INFO' });
  store.sendDeviceAll({ comm: 'DEVICE' });
  store.sendDeviceAll({ comm: 'PORT', data: { gpio: 0, command: 3 } });
};

onMounted(() => {
  void refreshTiles();
  requestState();
});

watch(serviceRunning, running => {
  if (!running) return;
  void refreshTiles();
  requestState();
});
</script>
