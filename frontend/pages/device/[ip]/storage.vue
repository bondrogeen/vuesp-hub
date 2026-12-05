<template>
  <main class="flex-auto max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ deviceName }}</h1>
        <p class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('deviceMenu.fs') }}</p>
      </div>
    </div>

    <ServiceStorage v-if="context" :context="context" />

    <VCard v-else :title="t('deviceMenu.fs')">
      <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('common.noData') }}</p>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { computed, onUnmounted, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { BlockBreadcrumb as VBreadcrumb, VCard } from 'vuesp-components/components';
import { createDownloadLink } from 'vuesp-components/helpers';
import { ServiceStorage } from 'vuesp-components/device';
import type { IDeviceEnums, IDeviceFilesApi, IDeviceServiceState, IFileEntry, IServiceStorageProps } from 'vuesp-components/device';

import { useAppStore } from '@/stores/AppStore';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import { api } from '@/utils/helpers.ts';
import type { IDeviceListItem } from '@/types';

const route = useRoute();
const { t } = useI18n();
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

const send = (key: string, data?: Record<string, unknown>): void => {
  store.sendDevice({ ip: ip.value, comm: key, data }, ack => {
    if (ack.status !== 'success') console.warn(`Device command ${key} failed for ${ip.value}: ${ack.message ?? ack.status}`);
  });
};

const listeners = new Set<(file: IFileEntry) => void>();

const onFiles = (listener: (file: IFileEntry) => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const stop = watch(() => events.value.length, () => {
  const event = events.value[events.value.length - 1];
  if (!event || event.ip !== ip.value || event.key !== 'FILES' || !event.data) return;
  for (const listener of listeners) listener(event.data as IFileEntry);
}, { flush: 'sync' });

onUnmounted(() => {
  stop();
  listeners.clear();
});

const deviceUrl = (path: string): string => {
  if (!recordId.value) throw new Error('Device is not connected');
  return `/api/v1/device/${recordId.value}/http/fs?file=${encodeURIComponent(path)}`;
};

const files: IDeviceFilesApi = {
  async upload(fileList, path) {
    if (!fileList?.length) return false;
    const body = new FormData();
    for (let index = 0; index < fileList.length; index += 1) {
      const file = fileList.item(index);
      if (file) body.append(`file[${index}]`, file, `${path}${file.name}`);
    }
    if (!recordId.value) return false;
    const response = await fetch(`/api/v1/device/${recordId.value}/http/fs`, {
      method: 'POST',
      body,
      credentials: 'same-origin',
    });
    if (!response.ok) return false;
    const result = await response.json() as { state?: boolean };
    return Boolean(result.state);
  },
  async remove(path) {
    if (!recordId.value) return false;
    const result = await api.delete<{ state?: boolean }>(`/device/${recordId.value}/http/fs?file=${encodeURIComponent(path)}`);
    return Boolean(result.state);
  },
  async format() {
    if (!recordId.value) return false;
    const result = await api.post<{ state?: boolean }>(`/device/${recordId.value}/http/fs?format=true`);
    return Boolean(result.state);
  },
  download(path, name) {
    createDownloadLink(deviceUrl(path), name);
  },
};

const context = computed<IServiceStorageProps['context'] | null>(() => {
  if (!entry.value || enums.value.KEY.FILES === undefined) return null;

  return {
    main: main.value,
    enums: enums.value,
    send,
    t,
    onDialog: request => appStore.setDialog({ ...request }),
    inlineMenu: true,
    files,
    onFiles,
  };
});

const breadcrumbs = computed(() => [
  { name: t('common.devices'), path: '/device/list/' },
  { name: deviceName.value, path: `/device/${encodeURIComponent(ip.value)}/` },
  { name: t('deviceMenu.fs') },
]);
</script>
