<template>
  <main class="flex-auto w-full max-w-(--breakpoint-2xl) p-4 md:p-6">
    <VBreadcrumb :items="breadcrumbs" class="mb-6" />

    <div v-if="errorMessage" role="alert" class="mb-4 rounded-md border border-red-400/50 bg-red-50/80 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-950/30 dark:text-red-200">
      {{ errorMessage }}
    </div>

    <div v-if="isLoading && !device" class="py-12 text-center text-sm text-gray-dark-25 dark:text-gray-main">
      {{ t('common.refreshing') }}
    </div>

    <template v-else-if="device">
      <div class="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div class="min-w-0">
          <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">{{ device.name }}</h1>
          <div class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-dark-25 dark:text-gray-main">
            <span class="inline-flex items-center gap-2 font-medium" :class="device.online ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'">
              <span class="h-2 w-2 rounded-full" :class="device.online ? 'bg-emerald-500' : 'bg-red-500'" />
              {{ device.online ? t('common.online') : t('common.offline') }}
            </span>
            <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
            <span>{{ device.ip }}</span>
            <span class="text-gray-light-10 dark:text-gray-dark-30">·</span>
            <span class="break-all">{{ device.deviceId }}</span>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <VButton
            type="icon"
            color="gray"
            :loading="isLoading"
            :disabled="isLoading"
            :title="t('common.refresh')"
            :aria-label="t('common.refresh')"
            @click="load"
          >
            <VIcon name="refresh" class="size-4" />
          </VButton>
        </div>
      </div>

      <VCard :title="t('informers.telemetry')" class="mb-6">
        <p v-if="!telemetryEntities.length" class="py-4 text-center text-sm text-gray-dark-25 dark:text-gray-main">
          {{ t('informers.noTelemetry') }}
        </p>

        <div v-else class="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <VCard v-for="entity in telemetryEntities" :key="entity.key" variant="outline" padding="lg">
            <div class="flex items-start justify-between gap-2">
              <p class="text-xs font-medium text-gray-dark-25 dark:text-gray-main">{{ entity.name }}</p>
              <span
                v-if="entityStatus(entity) !== 'live'"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-current/20 px-2 py-0.5 text-xs text-gray-dark-25 dark:text-gray-main"
              >
                <span class="h-2 w-2 rounded-full" :class="statusColor(entity)" />
                {{ statusLabel(entity) }}
              </span>
            </div>
            <p class="mt-2 break-words text-lg font-semibold text-gray-dark-40 dark:text-white">{{ displayValue(entity) }}</p>
          </VCard>
        </div>
      </VCard>

      <VCard :title="t('informers.controls')">
        <p v-if="!writableEntities.length" class="py-4 text-center text-sm text-gray-dark-25 dark:text-gray-main">
          {{ t('informers.noControls') }}
        </p>

        <ul v-else class="divide-y divide-gray-light-10 dark:divide-gray-dark-30">
          <li v-for="entity in writableEntities" :key="entity.key" class="flex flex-col gap-3 py-4 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between">
            <div class="min-w-0">
              <p class="font-medium text-gray-dark-40 dark:text-white">{{ entity.name }}</p>
              <p class="mt-1 break-all font-mono text-xs text-gray-main">{{ entity.key }}</p>
            </div>

            <div v-if="entity.available" class="w-full sm:w-72">
              <ObjectControl :device-id="device.deviceId" :entity="entity" compact />
            </div>
            <p v-else class="text-xs text-gray-main sm:w-72 sm:text-right" :title="t('informers.unavailable')">
              {{ t('informers.unavailable') }}
            </p>
          </li>
        </ul>
      </VCard>

      <VCard :title="t('informers.displayTitle')" class="mt-6">
        <div v-if="isDisplayLoading" class="py-4 text-center text-sm text-gray-dark-25 dark:text-gray-main">
          {{ t('common.refreshing') }}
        </div>

        <div v-else class="flex flex-col gap-4">
          <div class="flex flex-col gap-2">
            <label for="informer-display-mode" class="text-sm font-medium text-gray-dark-40 dark:text-white">
              {{ t('mode') }}
            </label>
            <select
              id="informer-display-mode"
              v-model="displayMode"
              class="h-10 w-full rounded-md border border-gray-light-10 bg-white/70 px-3 text-sm text-gray-dark-40 outline-none transition focus:border-cyan-main sm:w-72 dark:border-white/10 dark:bg-white/5 dark:text-white"
              @change="onDisplayChange"
            >
              <option value="tiles">{{ t('informers.modeTiles') }}</option>
              <option value="preview">{{ t('informers.modePreview') }}</option>
            </select>
          </div>

          <p v-if="displayMode === 'preview'" class="text-xs text-gray-dark-25 dark:text-gray-main">
            {{ t('informers.previewHint') }}
          </p>

          <p class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('informers.displayHint') }}</p>

          <p v-if="displayError" role="alert" class="text-sm text-red-600 dark:text-red-400">{{ displayError }}</p>
          <p v-if="displaySaved" role="status" class="text-sm text-emerald-600 dark:text-emerald-400">{{ t('informers.saved') }}</p>

          <div>
            <VButton
              color="blue"
              :loading="isDisplaySaving"
              :disabled="isDisplaySaving"
              @click="saveDisplayConfig"
            >
              {{ t('informers.save') }}
            </VButton>
          </div>
        </div>
      </VCard>
    </template>

    <VCard v-else :title="t('informers.notFound')">
      <div class="flex flex-col items-start gap-4 py-2">
        <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('informers.notFoundHint') }}</p>
        <VButton color="gray" to="/device/informers/">{{ t('informers.back') }}</VButton>
      </div>
    </VCard>
  </main>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { BlockBreadcrumb as VBreadcrumb, VButton, VCard, VIcon } from 'vuesp-components/components';

import ObjectControl from '@/components/device/ObjectControl.vue';
import { useWebSocketStore } from '@/stores/WebSocketStore';
import { api } from '@/utils/helpers.ts';
import type {
  IInformerDisplayConfig,
  IObjectDevice,
  IObjectEntity,
  IObjectsSnapshot,
  TInformerMode,
} from '@/types';

type TInformerUiMode = 'tiles' | 'preview';

const { t } = useI18n();
const route = useRoute();
const webSocketStore = useWebSocketStore();
const { objectDevices } = storeToRefs(webSocketStore);

const isLoading = ref(true);
const errorMessage = ref('');
const displayMode = ref<TInformerUiMode>('tiles');
const isDisplayLoading = ref(true);
const isDisplaySaving = ref(false);
const displayError = ref('');
const displaySaved = ref(false);

const deviceId = computed(() => {
  const raw = String((route.params as { deviceId?: string }).deviceId ?? '');
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
});

const device = computed<IObjectDevice | undefined>(() => objectDevices.value[deviceId.value]);

const telemetryEntities = computed<IObjectEntity[]>(() => {
  if (!device.value) return [];
  return device.value.entities
    .filter(entity => !entity.set)
    .sort((first, second) => first.key.localeCompare(second.key));
});

const writableEntities = computed<IObjectEntity[]>(() => {
  if (!device.value) return [];
  return device.value.entities
    .filter(entity => Boolean(entity.set))
    .sort((first, second) => first.key.localeCompare(second.key));
});

const breadcrumbs = computed(() => [
  { name: t('common.home'), path: '/' },
  { name: t('common.informers'), path: '/device/informers/' },
  { name: device.value?.name ?? t('informers.notFound') },
]);

const entityStatus = (entity: IObjectEntity): 'live' | 'stale' | 'unknown' | 'error' | 'offline' => {
  if (!device.value?.online) return 'offline';
  return entity.get?.status ?? 'unknown';
};

const statusLabel = (entity: IObjectEntity): string => t(`informers.status.${entityStatus(entity)}`);

const statusColor = (entity: IObjectEntity): string => {
  switch (entityStatus(entity)) {
    case 'live': return 'bg-emerald-500';
    case 'stale': return 'bg-amber-500';
    case 'error': return 'bg-red-500';
    case 'offline': return 'bg-red-500';
    default: return 'bg-gray-main';
  }
};

const displayValue = (entity: IObjectEntity): string => {
  if (entity.get?.display !== undefined) return String(entity.get.display);
  if (entity.get?.value !== undefined && entity.get.value !== '') return String(entity.get.value);
  return '—';
};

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

const toUiMode = (mode: TInformerMode | undefined): TInformerUiMode =>
  mode === 'tiles' ? 'tiles' : 'preview';

const loadDisplayConfig = async (): Promise<void> => {
  const id = deviceId.value;
  if (!id) {
    isDisplayLoading.value = false;
    return;
  }
  isDisplayLoading.value = true;
  displayError.value = '';
  try {
    const config = await api.get<IInformerDisplayConfig>(`/informers/${encodeURIComponent(id)}`);
    displayMode.value = toUiMode(config.mode);
  } catch (error) {
    displayError.value = error instanceof Error ? error.message : t('informers.displayLoadError');
  } finally {
    isDisplayLoading.value = false;
  }
};

const onDisplayChange = (): void => {
  displaySaved.value = false;
  displayError.value = '';
};

const saveDisplayConfig = async (): Promise<void> => {
  if (isDisplaySaving.value) return;
  isDisplaySaving.value = true;
  displayError.value = '';
  displaySaved.value = false;
  try {
    const config = await api.put<IInformerDisplayConfig>(`/informers/${encodeURIComponent(deviceId.value)}`, {
      body: JSON.stringify({
        mode: displayMode.value,
        panelId: null,
      }),
    });
    displayMode.value = toUiMode(config.mode);
    displaySaved.value = true;
  } catch (error) {
    displayError.value = error instanceof Error ? error.message : t('informers.saveError');
  } finally {
    isDisplaySaving.value = false;
  }
};

watch(deviceId, () => {
  if (deviceId.value) void loadDisplayConfig();
  else isDisplayLoading.value = false;
  if (device.value) {
    isLoading.value = false;
    return;
  }
  if (deviceId.value) void load();
});

onMounted(() => {
  webSocketStore.connect();
  void loadDisplayConfig();
  if (device.value) {
    isLoading.value = false;
    return;
  }
  void load();
});
</script>
