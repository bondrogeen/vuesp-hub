<template>
  <div>
    <div class="mb-6">
      <h1>{{ t('system.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-25 dark:text-gray-main">{{ t('system.subtitle') }}</p>
    </div>

    <div v-if="errorMessage" role="alert" class="mb-4 rounded-md border border-red-400/50 bg-red-50/80 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200">{{ errorMessage }}</div>

    <div class="grid gap-4 lg:grid-cols-2">
      <VCard :title="t('system.health')">
        <pre class="overflow-auto text-xs text-gray-dark-25 dark:text-gray-main">{{ JSON.stringify(health, null, 2) }}</pre>
      </VCard>
      <VCard :title="t('system.metrics')">
        <pre class="overflow-auto text-xs text-gray-dark-25 dark:text-gray-main">{{ JSON.stringify(metrics, null, 2) }}</pre>
      </VCard>
    </div>

    <VCard :title="t('system.adapters')" class="mt-4">
      <p v-if="!adapterStatus?.adapters.length" class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('system.noAdapters') }}</p>
      <template v-else>
        <ul class="divide-y divide-gray-light-10/60 dark:divide-white/5">
          <li v-for="adapter in adapterStatus.adapters" :key="adapter.id" class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2">
            <div class="min-w-0">
              <p class="truncate font-medium text-gray-dark-40 dark:text-white">{{ adapter.id }}</p>
              <p class="text-xs text-gray-dark-25 dark:text-gray-main">
                {{ adapter.protocol }} · {{ adapter.mode }} · {{ t('system.adapterDevices', { count: adapter.devices }) }}
              </p>
              <p v-if="adapter.health?.message" class="text-xs text-red-600 dark:text-red-300">{{ adapter.health.message }}</p>
            </div>
            <span class="rounded-full px-2 py-0.5 text-xs font-semibold uppercase tracking-wide" :class="adapterHealthClass(adapter)">
              {{ adapter.health?.status ?? 'unknown' }}
            </span>
          </li>
        </ul>
        <p class="mt-3 text-xs text-gray-dark-25 dark:text-gray-main">
          {{ t('system.adapterQueue', {
            pending: adapterStatus.queue.pending,
            inFlight: adapterStatus.queue.inFlight,
            failed: adapterStatus.queue.failed,
            timedOut: adapterStatus.queue.timedOut,
            rejected: adapterStatus.queue.rejected,
          }) }}
        </p>
      </template>
    </VCard>

    <VCard :title="t('system.audit')" class="mt-4">
      <p v-if="!audit.length" class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('system.noAudit') }}</p>
      <div v-else class="max-h-64 overflow-auto font-mono text-xs">
        <p v-for="(entry, index) in audit" :key="`${entry.at}:${index}`" class="border-b border-gray-light-10/60 py-1 text-gray-dark-25 dark:border-white/5 dark:text-gray-main">
          <span>{{ new Date(entry.at).toLocaleString() }}</span>
          <span class="ml-2 uppercase">{{ entry.result }}</span>
          <span class="ml-2">{{ entry.actor }} → {{ entry.action }}{{ entry.target ? ` (${entry.target})` : '' }}</span>
        </p>
      </div>
    </VCard>

    <VCard :title="t('system.logs')" class="mt-4">
      <div class="max-h-96 overflow-auto font-mono text-xs">
        <p v-for="entry in logs" :key="`${entry.timestamp}:${entry.message}`" class="border-b border-gray-light-10/60 py-1 text-gray-dark-25 dark:border-white/5 dark:text-gray-main">
          <span class="text-gray-main">{{ entry.timestamp }}</span>
          <span class="ml-2 uppercase">{{ entry.level }}</span>
          <span class="ml-2">{{ entry.context ? `[${entry.context}] ` : '' }}{{ entry.message }}</span>
        </p>
      </div>
    </VCard>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VCard } from 'vuesp-components/components';

import { api } from '@/utils/helpers.ts';

interface ILogEntry { timestamp: string; level: string; message: string; context?: string }
interface IHealth { status: string; services: Record<string, unknown> }
interface IMetrics { startedAt: number; eventsEmitted: number; eventErrors: number; logsWritten: number; logsDropped: number; timersActive: number }
interface IAuditEntry { at: number; actor: string; role?: string; action: string; target?: string; result: string }
interface IAdapterHealthInfo { status: string; message?: string; updatedAt?: number }
interface IAdapterInfo {
  id: string;
  protocol: string;
  mode: string;
  health?: IAdapterHealthInfo;
  devices: number;
}
interface IAdapterStatusInfo {
  status: string;
  adapters: IAdapterInfo[];
  queue: { pending: number; inFlight: number; completed: number; failed: number; rejected: number; timedOut: number; maxPending: number };
}

const { t } = useI18n();
const health = ref<IHealth | null>(null);
const metrics = ref<IMetrics | null>(null);
const logs = ref<ILogEntry[]>([]);
const audit = ref<IAuditEntry[]>([]);
const adapterStatus = ref<IAdapterStatusInfo | null>(null);
const errorMessage = ref('');

const loadSystem = async () => {
  const [healthResponse, metricsResponse, logsResponse, auditResponse, adaptersResponse] = await Promise.all([
    api.get<IHealth>('/system/health'),
    api.get<IMetrics>('/system/metrics'),
    api.get<{ items: ILogEntry[] }>('/system/logs?limit=100'),
    api.get<{ entries: IAuditEntry[] }>('/system/audit?limit=50'),
    api.get<IAdapterStatusInfo>('/adapters'),
  ]);
  health.value = healthResponse;
  metrics.value = metricsResponse;
  logs.value = logsResponse.items;
  audit.value = auditResponse.entries;
  adapterStatus.value = adaptersResponse;
};

const adapterHealthClass = (adapter: IAdapterInfo): string => {
  if (adapter.health?.status === 'ready') return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400';
  if (adapter.health?.status === 'error' || adapter.health?.status === 'degraded') {
    return 'bg-red-500/15 text-red-600 dark:text-red-300';
  }
  return 'bg-gray-dark-25/15 text-gray-dark-25 dark:text-gray-main';
};

onMounted(async () => {
  try {
    await loadSystem();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('system.loadError');
  }
});
</script>
