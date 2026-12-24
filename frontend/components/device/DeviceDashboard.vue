<template>
  <section class="mb-8 last:mb-0">
    <header class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <div class="flex min-w-0 items-center gap-3">
        <h2 class="truncate text-lg font-semibold text-gray-dark-40 dark:text-white">{{ device.name || device.ip }}</h2>

        <span class="glass-inset inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-gray-dark-25 dark:text-gray-light-10">
          <span class="h-2 w-2 rounded-full" :class="statusColor(online)"></span>
          {{ statusLabel(online) }}
        </span>
      </div>

      <span class="text-xs text-gray-dark-25 dark:text-gray-main">{{ device.ip }}</span>
    </header>

    <div v-if="items.length" class="grid grid-cols-[repeat(auto-fill,minmax(130px,1fr))] gap-4">
      <component
        :is="getComponent(tile.type)"
        v-for="(tile, index) in items"
        :key="`${tile.id}:${index}`"
        :class="duplicateIdSet.has(tile.id) ? 'ring-1 ring-red-500' : ''"
        v-bind="tileProps(tile)"
        @setState="onSetState(tile, $event)"
      >
        <template #icon="{ icon }">
          <VIcon :name="tileViewIcon(icon)" class="size-full" />
        </template>
      </component>
    </div>

    <p v-else class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('dashboard.noTiles') }}</p>
  </section>
</template>

<script setup lang="ts">
import type { Component } from 'vue';
import { computed, onBeforeUnmount, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { CardButton, CardDate, CardDimmer, CardInfo, CardInput, CardList, VIcon } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';
import type { IDashboardItem, IResolvedDashboardItem } from 'vuesp-dashboard-core';

import { useWebSocketStore } from '@/stores/WebSocketStore';
import type { TDeviceMain } from '@/stores/WebSocketStore';
import type { IDeviceListItem } from '@/types';
import { buildTileCommands, resolveTiles, tileViewIcon } from '@root/shared/dashboardTiles.ts';
import { isRecordValue } from '@root/shared/device.ts';
import { findDuplicateTileIds } from '@/utils/dashboardDuplicates.ts';

const props = defineProps<{ device: IDeviceListItem }>();

const { t } = useI18n();
const store = useWebSocketStore();
const { mains } = storeToRefs(store);

const cards: Record<string, Component> = {
  button: CardButton,
  date: CardDate,
  dimmer: CardDimmer,
  info: CardInfo,
  input: CardInput,
  list: CardList,
};

const getComponent = (type?: string): Component => cards[type ?? 'info'] ?? CardInfo;

const main = computed<TDeviceMain>(() => mains.value[props.device.ip] ?? { ports: {}, dallas: {}, slots: {} });

const isOnline = (state: TDeviceMain): boolean | null => {
  const ping = isRecordValue(state.ping) ? state.ping : undefined;
  const delta = typeof ping?.delta === 'number' ? ping.delta : null;
  return delta === null ? null : delta <= 5000;
};

const online = computed(() => isOnline(main.value));
const items = computed(() => resolveTiles(props.device.list ?? [], main.value, props.device.enums));
const duplicateIds = computed(() => findDuplicateTileIds(props.device.list ?? []));
const duplicateIdSet = computed(() => new Set(duplicateIds.value));

const toast = useToast();

let duplicateToastId: number | null = null;
let duplicateKey = '';

const removeDuplicateToast = (): void => {
  if (duplicateToastId === null) return;

  toast.remove(duplicateToastId);
  duplicateToastId = null;
};

watch(
  duplicateIds,
  ids => {
    const key = [...ids].sort().join(', ');

    if (key === duplicateKey) return;

    removeDuplicateToast();
    duplicateKey = key;

    if (!ids.length) return;

    duplicateToastId = toast.warning(t('dashboard.duplicateIds', { ids: ids.join(', ') }));
  },
  { immediate: true }
);

onBeforeUnmount(removeDuplicateToast);

const tileProps = (tile: IResolvedDashboardItem): Omit<IResolvedDashboardItem, 'id'> => {
  const { id: _id, ...rest } = tile;
  return rest;
};

const statusColor = (value: boolean | null): string => {
  if (value === null) return 'bg-gray-main';
  return value ? 'bg-emerald-500' : 'bg-red-500';
};

const statusLabel = (value: boolean | null): string => {
  if (value === null) return t('common.waitingForStatus');
  return value ? t('common.online') : t('common.offline');
};

const onSetState = (item: IDashboardItem, value: unknown): void => {
  for (const command of buildTileCommands(item, value, main.value, props.device.enums)) {
    store.sendDevice({ ip: props.device.ip, comm: command.comm, data: command.data }, ack => {
      if (ack.status !== 'success') {
        console.warn(`Device command ${command.comm} failed for ${props.device.ip}: ${ack.message ?? ack.status}`);
      }
    });
  }
};
</script>
