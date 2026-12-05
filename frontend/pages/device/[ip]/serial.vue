<template>
  <main class="flex-auto max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div class="mb-6">
      <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ deviceName }}</h1>
      <p class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('deviceMenu.serial') }}</p>
    </div>

    <ServiceSerial v-if="context" :context="context" />

    <VCard v-else :title="t('deviceMenu.serial')">
      <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('common.noData') }}</p>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { BlockBreadcrumb as VBreadcrumb, VCard } from 'vuesp-components/components';
import { ServiceSerial } from 'vuesp-components/device';
import type { IDeviceEnums, IDeviceServiceContext, IDeviceServiceState } from 'vuesp-components/device';

import { useWebSocketStore } from '@/stores/WebSocketStore';
import type { IDeviceListItem } from '@/types';

const route = useRoute();
const { t, locale } = useI18n();
const store = useWebSocketStore();
const { mains, list } = storeToRefs(store);

const ip = computed(() => decodeURIComponent(String((route.params as { ip?: string }).ip ?? '')));
const entry = computed<IDeviceListItem | undefined>(() => list.value.find(item => item.ip === ip.value));
const deviceName = computed(() => entry.value?.name ?? ip.value);
const main = computed<IDeviceServiceState>(() => (mains.value[ip.value] ?? { ports: {} }) as unknown as IDeviceServiceState);

const enums = computed<IDeviceEnums>(() => ({
  KEY: entry.value?.enums?.KEY ?? {},
  CMD: entry.value?.enums?.CMD ?? {},
  PORT: entry.value?.enums?.PORT ?? {},
}));

const send = (key: string, data?: Record<string, unknown>): void => {
  store.sendDevice({ ip: ip.value, comm: key, data }, ack => {
    if (ack.status !== 'success') {
      console.warn(`Device command ${key} failed for ${ip.value}: ${ack.message ?? ack.status}`);
    }
  });
};

const context = computed<IDeviceServiceContext | null>(() => {
  if (!entry.value || enums.value.KEY.SERIALPORT === undefined) return null;

  return {
    main: main.value,
    enums: enums.value,
    send,
    t,
    locale: locale.value === 'ru' ? 'ru' : 'en',
    storageKey: `vuesp.hub.${ip.value}:serial`,
  };
});

const breadcrumbs = computed(() => [
  { name: t('common.devices'), path: '/device/list/' },
  { name: deviceName.value, path: `/device/${encodeURIComponent(ip.value)}/` },
  { name: t('deviceMenu.serial') },
]);
</script>
