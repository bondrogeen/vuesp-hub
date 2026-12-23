<template>
  <main class="min-h-screen w-full p-3 md:p-6">
    <div v-if="!token" class="mx-auto max-w-md">
      <VCard tone="warning">
        <p class="py-6 text-center text-sm text-gray-dark-25 dark:text-gray-main">{{ t('display.noToken') }}</p>
      </VCard>
    </div>

    <div v-else-if="isLoading && !panel" class="mx-auto max-w-md">
      <VCard>
        <p class="py-6 text-center text-sm text-gray-dark-25 dark:text-gray-main">{{ t('display.loading') }}</p>
      </VCard>
    </div>

    <div v-else-if="!panel" class="mx-auto max-w-md">
      <VCard tone="danger">
        <p class="text-sm text-gray-dark-40 dark:text-white">{{ errorMessage || t('display.error') }}</p>
        <template #footer>
          <div class="flex justify-end">
            <VButton color="blue" @click="retry">{{ t('display.retry') }}</VButton>
          </div>
        </template>
      </VCard>
    </div>

    <template v-else>
      <VCard v-if="errorMessage" class="mb-3 md:mb-4" tone="danger">
        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p class="text-sm text-gray-dark-40 dark:text-white">{{ errorMessage }}</p>
          <VButton color="gray" size="sm" @click="retry">{{ t('display.retry') }}</VButton>
        </div>
      </VCard>

      <div v-if="!widgetViews.length" class="mx-auto max-w-md">
        <VCard>
          <p class="py-6 text-center text-sm text-gray-dark-25 dark:text-gray-main">{{ t('display.emptyPanel') }}</p>
        </VCard>
      </div>

      <section v-else class="grid grid-cols-1 gap-3 md:grid-cols-12 md:gap-4">
        <article
          v-for="item in widgetViews"
          :key="item.widget.id"
          class="min-w-0"
          :class="item.columnClass"
          :style="{ minHeight: `${item.minHeight}px` }"
        >
          <VCard :title="widgetTitle(item.widget, item.entity)" class="h-full">
            <template v-if="isReadOnlyWidget(item.widget)">
              <div class="flex h-full flex-col gap-2">
                <div
                  v-if="item.entity?.get && item.entity.get.status !== 'live'"
                  class="inline-flex w-fit items-center gap-2 text-xs text-gray-dark-25 dark:text-gray-main"
                >
                  <span class="h-2 w-2 rounded-full" :class="statusColor(item.entity.get.status)" />
                  <span>{{ statusLabel(item.entity.get.status) }}</span>
                </div>
                <p class="break-words text-2xl font-semibold text-gray-dark-40 dark:text-white">
                  {{ displayValue(item.entity) }}
                </p>
              </div>
            </template>

            <template v-else>
              <ObjectControl
                v-if="item.entity?.set && item.entity.available"
                :device-id="item.entity.deviceId"
                :entity="item.entity"
                :submit="createSubmit(item.entity)"
              />
              <p v-else class="text-xs text-gray-main">{{ t('informers.unavailable') }}</p>
            </template>
          </VCard>
        </article>
      </section>
    </template>
  </main>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { VButton, VCard } from 'vuesp-components/components';

import ObjectControl from '@/components/device/ObjectControl.vue';
import type {
  IActionResult,
  IMobilePanelSnapshot,
  IObjectEntity,
  IObjectGet,
  IPanel,
  IPanelWidget,
} from '@/types';

const POLL_INTERVAL_MS = 1500;
// Layout constants of the display grid: Tailwind spacing cannot derive a
// widget height from its grid row count, so it is applied inline.
const GRID_ROW_PX = 64;
const MIN_WIDGET_HEIGHT_PX = 96;

const COLUMN_CLASSES: Record<number, string> = {
  1: 'md:col-span-1',
  2: 'md:col-span-2',
  3: 'md:col-span-3',
  4: 'md:col-span-4',
  5: 'md:col-span-5',
  6: 'md:col-span-6',
  7: 'md:col-span-7',
  8: 'md:col-span-8',
  9: 'md:col-span-9',
  10: 'md:col-span-10',
  11: 'md:col-span-11',
  12: 'md:col-span-12',
};

const STATUS_COLORS: Record<IObjectGet['status'], string> = {
  live: 'bg-emerald-500',
  stale: 'bg-amber-500',
  unknown: 'bg-gray-main',
  error: 'bg-red-500',
};

const { t } = useI18n();
const route = useRoute();

const panel = ref<IPanel | null>(null);
const entities = ref<Record<string, IObjectEntity | null>>({});
const isLoading = ref(true);
const errorMessage = ref('');
let pollTimer: ReturnType<typeof setInterval> | null = null;
let isFetching = false;

const readQuery = (value: unknown): string => {
  const item = Array.isArray(value) ? value[0] : value;
  return typeof item === 'string' ? item : '';
};

const token = computed(() => readQuery(route.query.token));
const routeDeviceId = computed(() => readQuery(route.query.deviceId));
const panelId = computed<number | null>(() => {
  const raw = (route.params as { id?: string | string[] }).id;
  const value = Array.isArray(raw) ? raw[0] : raw;
  const id = Number(String(value ?? ''));
  return Number.isInteger(id) && id > 0 ? id : null;
});

const columnClass = (width: number): string => {
  const clamped = Math.min(12, Math.max(1, Math.round(width)));
  return COLUMN_CLASSES[clamped] ?? 'col-span-1';
};

const widgetMinHeight = (height: number): number =>
  Math.max(MIN_WIDGET_HEIGHT_PX, (Number.isFinite(height) ? Math.max(0, height) : 0) * GRID_ROW_PX);

const widgetViews = computed(() =>
  [...(panel.value?.widgets ?? [])]
    .sort((first, second) => first.pos.y - second.pos.y || first.pos.x - second.pos.x)
    .map(widget => ({
      widget,
      entity: entities.value[widget.entityId] ?? null,
      columnClass: columnClass(widget.pos.w),
      minHeight: widgetMinHeight(widget.pos.h),
    })),
);

const isReadOnlyWidget = (widget: IPanelWidget): boolean =>
  widget.type === 'info' || widget.type === 'custom' || widget.type === 'chart';

const widgetTitle = (widget: IPanelWidget, entity: IObjectEntity | null): string =>
  entity?.name ?? widget.entityId;

const displayValue = (entity: IObjectEntity | null): string => {
  const value = entity?.get?.display ?? entity?.get?.value;
  return value === undefined || value === null ? '—' : String(value);
};

const statusLabel = (status: IObjectGet['status']): string => t(`informers.status.${status}`);

const statusColor = (status: IObjectGet['status']): string => STATUS_COLORS[status] ?? 'bg-gray-main';

const responseErrorMessage = async (response: Response): Promise<string> => {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body?.error === 'string') return body.error;
    if (body?.error && typeof body.error === 'object') {
      const message = (body.error as { message?: unknown }).message;
      if (typeof message === 'string') return message;
    }
  } catch {
    // The response may not contain JSON.
  }
  return response.statusText || t('display.error');
};

const load = async (): Promise<void> => {
  if (!token.value) return;
  if (panelId.value === null) {
    errorMessage.value = t('display.error');
    isLoading.value = false;
    return;
  }
  if (isFetching) return;

  isFetching = true;
  if (!panel.value) isLoading.value = true;
  try {
    const response = await fetch(`/api/v1/mobile/panels/${panelId.value}`, {
      headers: { Authorization: `Bearer ${token.value}` },
      credentials: 'omit',
    });
    if (!response.ok) {
      throw new Error(await responseErrorMessage(response));
    }

    const snapshot = (await response.json()) as IMobilePanelSnapshot;
    panel.value = snapshot.panel;
    entities.value = snapshot.entities ?? {};
    errorMessage.value = '';
  } catch (error) {
    errorMessage.value = error instanceof Error && error.message ? error.message : t('display.error');
  } finally {
    isLoading.value = false;
    isFetching = false;
  }
};

const actionErrorMessage = (result: IActionResult | null): string => {
  const error = result?.error;
  if (typeof error === 'string') return error;
  if (error && typeof error.message === 'string') return error.message;
  return '';
};

const submitAction = async (entity: IObjectEntity, value: unknown): Promise<void> => {
  const response = await fetch('/api/v1/mobile/action', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token.value}`,
      'Content-Type': 'application/json',
    },
    credentials: 'omit',
    body: JSON.stringify({
      deviceId: entity.deviceId || routeDeviceId.value,
      entityKey: entity.key,
      value,
    }),
  });

  let result: IActionResult | null = null;
  try {
    result = (await response.json()) as IActionResult;
  } catch {
    // A successful action may have an empty or non-JSON body.
  }

  if (!response.ok) {
    throw new Error(actionErrorMessage(result) || response.statusText || t('display.actionError'));
  }
  if (result?.status === 'failed' || result?.status === 'timeout') {
    throw new Error(actionErrorMessage(result) || t('display.actionError'));
  }

  await load();
};

const createSubmit = (entity: IObjectEntity) => (value: unknown): Promise<void> => submitAction(entity, value);

const retry = (): void => {
  void load();
};

onMounted(() => {
  if (!token.value) {
    isLoading.value = false;
    return;
  }
  void load();
  pollTimer = setInterval(() => {
    void load();
  }, POLL_INTERVAL_MS);
});

onBeforeUnmount(() => {
  if (pollTimer !== null) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
});
</script>
