<template>
  <main class="flex-auto max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ deviceName }}</h1>
        <p class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ ip }}</p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <span class="glass-inset inline-flex items-center gap-2 rounded-full px-3 py-2 text-xs font-medium text-gray-dark-25 dark:text-gray-light-10">
          <span class="h-2 w-2 rounded-full" :class="online ? 'bg-emerald-500' : 'bg-red-500'"></span>
          {{ online ? t('common.online') : t('common.offline') }}
        </span>

        <VButton variant="outline" color="gray" :title="t('common.refresh')" :aria-label="t('common.refresh')" @click="refresh">
          <VIcon name="refresh" class="size-4" />
        </VButton>
      </div>
    </div>

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <VCard :title="t('deviceHome.info')" class="lg:col-span-2">
        <dl class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div v-for="item in infoRows" :key="item.label" class="flex items-center justify-between gap-4 border-b border-gray-light-10/60 pb-2 last:border-b-0 dark:border-white/5">
            <dt class="text-xs uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ item.label }}</dt>
            <dd class="text-sm font-medium text-gray-dark-40 dark:text-white">{{ item.value }}</dd>
          </div>
        </dl>
      </VCard>

      <VCard :title="t('deviceHome.actions')">
        <div class="flex flex-col gap-2">
          <VButton variant="soft" color="blue" :to="`/device/${encodeURIComponent(ip)}/dashboard/`">{{ t('common.dashboard') }}</VButton>
          <VButton variant="soft" color="gray" :to="`/device/${encodeURIComponent(ip)}/gpio/`">{{ t('deviceMenu.gpio') }}</VButton>
          <VButton variant="soft" color="gray" :to="`/device/${encodeURIComponent(ip)}/serial/`">{{ t('deviceMenu.serial') }}</VButton>
          <VButton variant="outline" color="red" @click="confirmReboot">{{ t('deviceHome.reboot') }}</VButton>
        </div>
      </VCard>

      <VCard :title="t('deviceHome.io')" class="lg:col-span-2">
        <div class="grid grid-cols-2 gap-6 sm:grid-cols-4">
          <div>
            <p class="mb-2 text-xs uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('deviceHome.inputs') }}</p>
            <div class="flex flex-wrap gap-2">
              <span
                v-for="bit in bits"
                :key="`in-${bit}`"
                class="inline-flex h-8 min-w-10 items-center justify-center rounded-md text-xs font-medium"
                :class="inputBit(bit) ? 'bg-cyan-main/15 text-cyan-main' : 'bg-gray-light-20/60 text-gray-main dark:bg-white/5'"
              >{{ bit }}</span>
            </div>
          </div>

          <div>
            <p class="mb-2 text-xs uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('deviceHome.outputs') }}</p>
            <div class="flex flex-wrap gap-2">
              <span
                v-for="bit in bits"
                :key="`out-${bit}`"
                class="inline-flex h-8 min-w-10 items-center justify-center rounded-md text-xs font-medium"
                :class="outputBit(bit) ? 'bg-amber-main/20 text-amber-main' : 'bg-gray-light-20/60 text-gray-main dark:bg-white/5'"
              >{{ bit }}</span>
            </div>
          </div>

          <div>
            <p class="mb-2 text-xs uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('deviceHome.analog') }}</p>
            <p class="text-lg font-semibold">{{ deviceState.analog ?? '—' }}</p>
          </div>

          <div>
            <p class="mb-2 text-xs uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('deviceHome.rtc') }}</p>
            <p class="text-lg font-semibold">{{ rtcText }}</p>
          </div>
        </div>
      </VCard>

      <VCard :title="t('deviceHome.messages')" class="lg:col-span-3">
        <div v-if="messages.length" class="space-y-1 font-mono text-xs">
          <p v-for="message in messages" :key="`${message.at}-${message.text}`" class="break-words">
            <span class="text-gray-main">{{ formatTime(message.at) }}</span>
            <span class="ms-2">{{ message.text }}</span>
          </p>
        </div>
        <p v-else class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('deviceHome.noMessages') }}</p>
      </VCard>
    </div>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted } from 'vue';
import { storeToRefs } from 'pinia';
import { useRoute } from 'vue-router';
import { useI18n } from 'vue-i18n';
import { BlockBreadcrumb as VBreadcrumb, VButton, VCard, VIcon } from 'vuesp-components/components';

import { useAppStore } from '@/stores/AppStore';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import { resolveTiles } from '@root/shared/dashboardTiles.ts';
import type { IDeviceListItem } from '@/types';

const route = useRoute();
const { t } = useI18n();
const store = useWebSocketStore();
const appStore = useAppStore();
const { mains, list, events } = storeToRefs(store);

const bits = [1, 2, 3, 4, 5, 6];

const ip = computed(() => decodeURIComponent(String((route.params as { ip?: string }).ip ?? '')));
const entry = computed<IDeviceListItem | undefined>(() => list.value.find(item => item.ip === ip.value));
const deviceName = computed(() => entry.value?.name ?? ip.value);
const main = computed(() => mains.value[ip.value] ?? { ports: {}, dallas: {}, slots: {} });
const info = computed<Record<string, unknown>>(() => (main.value.info ?? {}) as Record<string, unknown>);
const deviceState = computed<Record<string, unknown>>(() => (main.value.device ?? {}) as Record<string, unknown>);

const online = computed(() => {
  const ping = main.value.ping as { delta?: number } | undefined;
  return typeof ping?.delta === 'number' ? ping.delta <= 5000 : null;
});

const firmware = computed(() => {
  const value = info.value.firmware;
  return Array.isArray(value) ? value.join('.') : '—';
});

const uptime = computed(() => {
  const seconds = Number(info.value.uptime ?? 0);
  if (!seconds) return '—';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [days ? `${days}${t('deviceHome.daysShort')}` : '', `${hours}${t('deviceHome.hoursShort')}`, `${minutes}${t('deviceHome.minutesShort')}`].filter(Boolean).join(' ');
});

const bytes = (value: unknown): string => {
  const number = Number(value ?? 0);
  if (!number) return '—';
  if (number >= 1024 * 1024) return `${(number / 1024 / 1024).toFixed(1)} MB`;
  return `${(number / 1024).toFixed(1)} KB`;
};

const infoRows = computed(() => [
  { label: t('deviceHome.firmware'), value: firmware.value },
  { label: t('deviceHome.board'), value: String(info.value.board ?? '—') },
  { label: t('deviceHome.uptime'), value: uptime.value },
  { label: t('deviceHome.freeHeap'), value: bytes(info.value.freeHeap) },
  { label: t('deviceHome.flash'), value: `${bytes(info.value.usedBytes)} / ${bytes(info.value.totalBytes)}` },
  { label: t('deviceHome.clients'), value: String(info.value.clients ?? '—') },
]);

const tiles = computed(() => resolveTiles(entry.value?.list ?? [], main.value, entry.value?.enums));

const tileValue = (id: string): boolean | null => {
  const tile = tiles.value.find(item => item.id === id);
  return tile ? Boolean(tile.value) : null;
};

const inputBit = (bit: number): boolean => tileValue(`device.input.${bit}`) ?? Boolean((Number(deviceState.value.input ?? 0) >> (bit - 1)) & 1);
const outputBit = (bit: number): boolean => tileValue(`device.output.${bit}`) ?? Boolean((Number(deviceState.value.output ?? 0) >> (bit - 1)) & 1);

const rtcText = computed(() => {
  const now = Number(deviceState.value.now ?? 0);
  if (!now) return '—';
  const date = new Date(now * 1000);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString();
});

const messages = computed(() => events.value
  .filter(event => event.ip === ip.value && event.key === 'MESSAGE')
  .slice(-20)
  .map(event => ({
    at: event.at,
    text: String((event.data as { text?: unknown } | undefined)?.text ?? ''),
  })));

const formatTime = (timestamp: number): string => new Date(timestamp).toLocaleTimeString();

const send = (key: string, data?: Record<string, unknown>): void => {
  store.sendDevice({ ip: ip.value, comm: key, data }, ack => {
    if (ack.status !== 'success') console.warn(`Device command ${key} failed for ${ip.value}: ${ack.message ?? ack.status}`);
  });
};

const refresh = (): void => {
  send('INFO');
  send('DEVICE');
  send('PORT', { gpio: 0, command: 3 });
};

const onReboot = (): void => send('REBOOT');
const confirmReboot = (): void => appStore.setDialog({ value: true, message: t('dialog.doRestart'), callback: onReboot });

onMounted(refresh);

const breadcrumbs = computed(() => [
  { name: t('common.devices'), path: '/device/list/' },
  { name: deviceName.value, path: `/device/${encodeURIComponent(ip.value)}/` },
]);
</script>
