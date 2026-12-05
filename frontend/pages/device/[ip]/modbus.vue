<template>
  <main class="flex-auto max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div class="mb-6">
      <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ deviceName }}</h1>
      <p class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('deviceMenu.modbus') }}</p>
    </div>

    <ServiceModbus v-if="context" :context="context" />

    <VCard v-else :title="t('deviceMenu.modbus')">
      <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ loading ? t('common.refreshing') : t('common.noData') }}</p>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import VuespStruct from 'vuesp-struct';
import { BlockBreadcrumb as VBreadcrumb, VCard } from 'vuesp-components/components';
import { ServiceModbus } from 'vuesp-components/device';
import type {
  IDeviceEnums,
  IDeviceServiceState,
  IModbusMap,
  IModbusServiceContext,
  IModbusStruct,
} from 'vuesp-components/device';

import { useAppStore } from '@/stores/AppStore';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import { api } from '@/utils/helpers.ts';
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

const map = ref<IModbusMap | null>(null);
const deviceLocales = ref<Record<string, Record<string, unknown>>>({});
const codec = ref<IModbusStruct | null>(null);
const loading = ref(false);

const loadMap = async (): Promise<void> => {
  if (!recordId.value) return;
  loading.value = true;
  try {
    const profile = await api.get<{ modbusMap?: IModbusMap; struct?: Record<string, unknown>; locales?: Record<string, Record<string, unknown>> }>(`/device/${recordId.value}/http/default.json`);
    deviceLocales.value = profile.locales ?? {};
    if (!profile.modbusMap || !profile.struct) {
      map.value = null;
      codec.value = null;
      return;
    }
    const instance = new VuespStruct();
    instance.init(profile.struct as unknown as Parameters<typeof instance.init>[0]);
    map.value = profile.modbusMap;
    codec.value = instance as unknown as IModbusStruct;
  } catch (error) {
    console.warn('Could not load device Modbus map:', error);
  } finally {
    loading.value = false;
  }
};

onMounted(loadMap);
watch(recordId, () => void loadMap());

const enums = computed<IDeviceEnums>(() => ({
  KEY: entry.value?.enums?.KEY ?? {},
  CMD: entry.value?.enums?.CMD ?? {},
  PORT: entry.value?.enums?.PORT ?? {},
  MODBUS: entry.value?.enums?.MODBUS ?? {},
}));

const send = (key: string, data?: Record<string, unknown>): void => {
  store.sendDevice({ ip: ip.value, comm: key, data }, ack => {
    if (ack.status !== 'success') console.warn(`Device command ${key} failed for ${ip.value}: ${ack.message ?? ack.status}`);
  });
};

const listeners = new Set<(key: string, data?: unknown) => void>();

const onMessages = (listener: (key: string, data?: unknown) => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

const stop = watch(() => events.value.length, () => {
  const event = events.value[events.value.length - 1];
  if (!event || event.ip !== ip.value) return;
  const key = String(event.key ?? '').toUpperCase();
  if (!['MODBUS', 'MODBUSPROFILE', 'MODBUSRAW', 'PORT'].includes(key)) return;
  for (const listener of listeners) listener(key, event.data);
}, { flush: 'sync' });

onUnmounted(() => {
  stop();
  listeners.clear();
});

const getDeviceMessage = (key: string): string | undefined => {
  const tree = deviceLocales.value[locale.value] ?? deviceLocales.value.en ?? {};
  let value: unknown = tree;
  for (const part of key.split('.')) {
    if (typeof value !== 'object' || value === null) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return typeof value === 'string' ? value : undefined;
};

const translate = (key: string, params?: Record<string, string | number>): string => {
  const value = getDeviceMessage(key);
  if (!value) return t(key, params ?? {});
  return value.replace(/{(\w+)}/g, (match, name: string) => String(params?.[name] ?? match));
};

const context = computed<IModbusServiceContext | null>(() => {
  if (!entry.value || !map.value || !codec.value) return null;

  return {
    map: map.value,
    struct: codec.value,
    main: main.value as unknown as Record<string, unknown>,
    enums: {
      KEY: enums.value.KEY,
      CMD: enums.value.CMD,
      MODBUS: enums.value.MODBUS,
    },
    send,
    t: translate,
    onMessages,
    onDialog: request => appStore.setDialog({ ...request }),
  };
});

const breadcrumbs = computed(() => [
  { name: t('common.devices'), path: '/device/list/' },
  { name: deviceName.value, path: `/device/${encodeURIComponent(ip.value)}/` },
  { name: t('deviceMenu.modbus') },
]);
</script>
