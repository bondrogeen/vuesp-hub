<template>
  <main class="flex-auto max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ deviceName }}</h1>
        <p class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('deviceMenu.settings') }}</p>
      </div>
    </div>

    <ServiceSettings v-if="context" :context="context" />

    <VCard v-else :title="t('deviceMenu.settings')">
      <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('common.noData') }}</p>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { computed, onUnmounted, reactive, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { BlockBreadcrumb as VBreadcrumb, VCard } from 'vuesp-components/components';
import { ServiceSettings } from 'vuesp-components/device';
import type { IDeviceEnums, IDeviceServiceState, IServiceSettingsProps, ISettings } from 'vuesp-components/device';

import { setLocale as setHubLocale } from '@/i18n/index.ts';
import { useAppStore } from '@/stores/AppStore';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import type { IDeviceListItem } from '@/types';

const route = useRoute();
const { t, locale } = useI18n();
const store = useWebSocketStore();
const appStore = useAppStore();
const { mains, list, menus, events } = storeToRefs(store);

const ip = computed(() => decodeURIComponent(String((route.params as { ip?: string }).ip ?? '')));
const entry = computed<IDeviceListItem | undefined>(() => list.value.find(item => item.ip === ip.value));
const deviceName = computed(() => entry.value?.name ?? ip.value);
const main = computed<IDeviceServiceState>(() => (mains.value[ip.value] ?? { ports: {} }) as unknown as IDeviceServiceState);
const recordId = computed(() => menus.value.find(item => item.ip === ip.value)?.recordId);

const enums = computed<IDeviceEnums>(() => ({
  KEY: entry.value?.enums?.KEY ?? {},
  CMD: entry.value?.enums?.CMD ?? {},
  PORT: entry.value?.enums?.PORT ?? {},
}));

const settingsState = reactive<ISettings>({
  wifiDhcp: 1,
  wifiMode: 0,
  authMode: 0,
  version: 0,
  device: 0,
  discovery: 0,
  discoveryInterval: 5,
  discoveryPort: 12345,
  wifiIp: [0, 0, 0, 0],
  wifiSubnet: [0, 0, 0, 0],
  wifiGateway: [0, 0, 0, 0],
  wifiDns: [0, 0, 0, 0],
  wifiSsid: '',
  wifiPass: '',
  authLogin: '',
  authPass: '',
  ethEnabled: 0,
  ethDhcp: 1,
  ethIp: [0, 0, 0, 0],
  ethSubnet: [0, 0, 0, 0],
  ethGateway: [0, 0, 0, 0],
  ethDns: [0, 0, 0, 0],
});

watch(() => main.value.settings, value => Object.assign(settingsState, value), { immediate: true, deep: true });

const send = (key: string, data?: Record<string, unknown>): void => {
  store.sendDevice({ ip: ip.value, comm: key, data }, ack => {
    if (ack.status !== 'success') console.warn(`Device command ${key} failed for ${ip.value}: ${ack.message ?? ack.status}`);
  });
};

const scanResults = new Set<(key: string, data?: unknown) => void>();

const onMessages = (listener: (key: string, data?: unknown) => void): (() => void) => {
  scanResults.add(listener);
  return () => scanResults.delete(listener);
};

const stop = watch(() => events.value.length, () => {
  const event = events.value[events.value.length - 1];
  if (!event || event.ip !== ip.value) return;
  const key = String(event.key ?? '').toUpperCase();
  if (key !== 'SETTINGS' && key !== 'SCAN') return;
  for (const listener of scanResults) listener(key, event.data);
}, { flush: 'sync' });

onUnmounted(() => {
  stop();
  scanResults.clear();
});

const onFlash = async (body: FormData): Promise<unknown> => {
  if (!recordId.value) return undefined;
  const response = await fetch(`/api/v1/device/${recordId.value}/http/update`, {
    method: 'POST',
    body,
    credentials: 'same-origin',
  });
  if (!response.ok) return undefined;
  return response.json();
};

const onShowInfo = (): void => {
  appStore.setDialog({
    value: true,
    title: t('deviceHome.info'),
    message: `${t('deviceHome.firmware')}: ${Array.isArray(main.value.info?.firmware) ? main.value.info?.firmware.join('.') : '—'}`,
  });
};

const features = computed(() => ({
  ethernet: Boolean(main.value.info?.ethernet || settingsState.ethEnabled),
  discovery: true,
}));

const context = computed<IServiceSettingsProps['context'] | null>(() => {
  if (!entry.value || enums.value.KEY.SETTINGS === undefined) return null;

  return {
    main: main.value,
    enums: enums.value,
    send,
    t,
    settings: settingsState,
    inlineMenu: true,
    features: features.value,
    locales: ['ru', 'en'],
    locale: locale.value === 'ru' ? 'ru' : 'en',
    setLocale: value => setHubLocale(value as 'ru' | 'en'),
    onDialog: request => appStore.setDialog({ ...request }),
    onMessages,
    onFlash,
    onShowInfo,
  };
});

const breadcrumbs = computed(() => [
  { name: t('common.devices'), path: '/device/list/' },
  { name: deviceName.value, path: `/device/${encodeURIComponent(ip.value)}/` },
  { name: t('deviceMenu.settings') },
]);
</script>
