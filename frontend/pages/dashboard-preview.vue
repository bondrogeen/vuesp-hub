<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { GridStack as GridStackComponent, GridStackItem } from 'gridstack/dist/vue';
import type { GridStackNode, GridStackOptions } from 'gridstack/dist/vue';
import type { GridStack as GridStackInstance } from 'gridstack';
import 'gridstack/dist/gridstack.min.css';

import {
  BlockBreadcrumb as VBreadcrumb,
  createBlockContext,
  VBadge,
  VButton,
  VCard,
  VDialog,
  VIcon,
} from 'vuesp-components/components';
import type { IBlockConfig } from 'vuesp-components/components';
import {
  bmsWidgetDefinition,
  buttonWidgetDefinition,
  chartWidgetDefinition,
  infoWidgetDefinition,
  switchWidgetDefinition,
  WidgetHost,
} from 'vuesp-components/widgets';
import type { IWidgetActionEvent, IWidgetDefinition, IWidgetInfoItem } from 'vuesp-components/widgets';

import { useAppStore } from '@/stores/AppStore';
import { api } from '@/utils/helpers.ts';

type TWidgetType = 'bms' | 'info' | 'button' | 'switch' | 'chart';

interface IWidgetTile {
  id: string;
  type: TWidgetType;
  x?: number;
  y?: number;
  w: number;
  h: number;
  config: IBlockConfig;
}

const STORAGE_KEY = 'vuesp.hub.dashboardPreview.v4';

const DEFINITIONS: Record<TWidgetType, IWidgetDefinition> = {
  bms: bmsWidgetDefinition,
  info: infoWidgetDefinition,
  chart: chartWidgetDefinition,
  switch: switchWidgetDefinition,
  button: buttonWidgetDefinition,
};

const TEXT_KEYS: Record<TWidgetType, string> = {
  bms: 'dashboardPreview.typeText.bms',
  info: 'dashboardPreview.typeText.info',
  button: 'dashboardPreview.typeText.button',
  switch: 'dashboardPreview.typeText.switch',
  chart: 'dashboardPreview.typeText.chart',
};

const DEFAULT_SIZES: Record<TWidgetType, { w: number; h: number }> = {
  bms: { w: 6, h: 4 },
  info: { w: 3, h: 3 },
  chart: { w: 3, h: 3 },
  switch: { w: 3, h: 2 },
  button: { w: 3, h: 2 },
};

const WIDGET_TYPES = Object.keys(DEFINITIONS) as TWidgetType[];

const { t, locale } = useI18n();
const appStore = useAppStore();

const translate = (key: string, params?: Record<string, string | number>): string => t(key, params ?? {});

const gridRef = useTemplateRef<{ getGrid: () => GridStackInstance | null }>('grid');

const pickerOpen = ref(false);
const resetOpen = ref(false);
const locked = ref(false);
const saving = ref(false);
const serverError = ref(false);
const isReady = ref(false);

let isHydrating = true;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
let saveVersion = 0;

const makeId = (type: TWidgetType): string =>
  `${type}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

const isWidgetType = (value: unknown): value is TWidgetType =>
  typeof value === 'string' && WIDGET_TYPES.includes(value as TWidgetType);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const makeConfig = (id: string, type: TWidgetType): IBlockConfig => ({
  id,
  type,
  provider: 'demo',
  bindings: { ...(DEFINITIONS[type].defaults ?? {}) },
  units: {},
});

const parseLayout = (value: unknown): IWidgetTile[] | null => {
  if (!Array.isArray(value)) return null;

  const tiles = value
    .filter((item): item is Record<string, unknown> => {
      if (!isRecord(item)) return false;
      return (
        typeof item.id === 'string' &&
        isWidgetType(item.type) &&
        typeof item.w === 'number' &&
        typeof item.h === 'number'
      );
    })
    .map((item): IWidgetTile => {
      const id = String(item.id);
      const type = item.type as TWidgetType;
      const config =
        isRecord(item.config) && isRecord(item.config.bindings)
          ? ({ ...(item.config as unknown as IBlockConfig), id, type } as IBlockConfig)
          : makeConfig(id, type);

      return {
        id,
        type,
        x: typeof item.x === 'number' ? item.x : undefined,
        y: typeof item.y === 'number' ? item.y : undefined,
        w: Number(item.w),
        h: Number(item.h),
        config,
      };
    });

  return tiles.length ? tiles : null;
};

const readLayout = (): IWidgetTile[] | null => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return parseLayout(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
};

const defaultTiles = (): IWidgetTile[] => {
  const layout: Array<{ type: TWidgetType; x: number; y: number }> = [
    { type: 'bms', x: 0, y: 0 },
    { type: 'info', x: 6, y: 0 },
    { type: 'chart', x: 9, y: 0 },
    { type: 'switch', x: 6, y: 3 },
    { type: 'button', x: 9, y: 3 },
  ];

  return layout.map(({ type, x, y }) => {
    const id = makeId(type);

    return { id, type, x, y, w: DEFAULT_SIZES[type].w, h: DEFAULT_SIZES[type].h, config: makeConfig(id, type) };
  });
};

const storedLayout = readLayout();
const tiles = ref<IWidgetTile[]>(storedLayout ?? defaultTiles());

const tilesCount = computed(() => tiles.value.length);

const gridOptions: GridStackOptions = {
  column: 12,
  cellHeight: 72,
  margin: 4,
  mode: 'top',
  draggable: { handle: '[data-widget-drag]', cancel: 'button, a, input, select, textarea' },
  resizable: { handles: 'all' },
  columnOpts: {
    breakpointForWindow: false,
    breakpoints: [
      { w: 520, c: 1, layout: 'list' },
      { w: 900, c: 6, layout: 'moveScale' },
      { w: 1280, c: 12, layout: 'moveScale' },
    ],
  },
};

const widgetList = computed(() =>
  WIDGET_TYPES.map((type) => ({
    type,
    definition: DEFINITIONS[type],
    label: translate(DEFINITIONS[type].labelKey),
    text: translate(TEXT_KEYS[type]),
  })),
);

const demoDevice = {
  voltage: 12984,
  current: -125,
  SOC: 78,
  capacity: 5200,
  fccRaw: 10000,
  cycle: 42,
  cell1: 3248,
  cell2: 3251,
  cell3: 3246,
  cell4: 3249,
  temp1: 221,
  temp2: 224,
  temp3: 219,
  temp4: 222,
  cellCount: 4,
  tempCount: 4,
  status3: 6,
  protectionStatus: 0,
  version: 'Saihang 1.2',
  serial: 'SN-001',
  lastTime: Date.now(),
};

const chartValues = [12, 18, 9, 22, 17, 25, 20, 28, 24, 30, 26, 33];

const infoItems = computed<IWidgetInfoItem[]>(() => [
  {
    id: 'temperature',
    label: translate('dashboardPreview.sensor.temperature'),
    value: 23.4,
    unit: '°C',
    icon: 'therm',
  },
  {
    id: 'humidity',
    label: translate('dashboardPreview.sensor.humidity'),
    value: 46,
    unit: '%',
    icon: 'droplets',
  },
  {
    id: 'co2',
    label: translate('dashboardPreview.sensor.co2'),
    value: 612,
    unit: 'ppm',
    icon: 'leaf',
  },
  {
    id: 'power',
    label: translate('dashboardPreview.sensor.power'),
    value: 1.8,
    unit: 'kW',
    icon: 'bolt',
  },
]);

const demoContext = computed(() =>
  createBlockContext('hub', {
    device: demoDevice,
    info: {
      name: 'vuesp.demo',
      firmware: '6.8.1',
      uptime: 123456,
      freeHeap: 123456,
      humidity: 46,
      co2: 612,
      power: 1.8,
      items: infoItems.value,
    },
    chart: { values: chartValues },
  }),
);

const widgetConfigFor = (tile: IWidgetTile) => ({
  locale: locale.value,
});

const itemOptions = (tile: IWidgetTile) => ({
  x: tile.x,
  y: tile.y,
  w: tile.w,
  h: tile.h,
  minW: DEFINITIONS[tile.type].minSize.w,
  minH: DEFINITIONS[tile.type].minSize.h,
  autoPosition: tile.x === undefined || tile.y === undefined,
});

const persistRemote = async (layout: IWidgetTile[], version: number): Promise<void> => {
  try {
    await api.put<{ tiles: IWidgetTile[] | null }>('/dashboard-preview/', {
      body: JSON.stringify({ tiles: layout }),
    });
    if (version === saveVersion) {
      saving.value = false;
      serverError.value = false;
    }
  } catch (error) {
    console.warn('Dashboard preview sync failed', error);
    if (version === saveVersion) {
      saving.value = false;
      serverError.value = true;
    }
  }
};

const queueSave = () => {
  if (isHydrating) return;

  saving.value = true;
  serverError.value = false;
  const version = ++saveVersion;
  if (saveTimer) clearTimeout(saveTimer);

  saveTimer = setTimeout(() => {
    saveTimer = null;
    const layout = tiles.value;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout));
    void persistRemote(layout, version);
  }, 300);
};

const updateConfig = (tile: IWidgetTile, config: IBlockConfig) => {
  tile.config = { ...config, id: tile.id, type: tile.type };
  queueSave();
};

const onChange = (_event: Event, nodes: GridStackNode[]) => {
  const grid = gridRef.value?.getGrid();
  if (isHydrating || !grid || grid.getColumn() !== 12) return;

  for (const node of nodes) {
    const tile = tiles.value.find((item) => item.id === node.id);
    if (!tile) continue;

    tile.x = node.x ?? tile.x;
    tile.y = node.y ?? tile.y;
    tile.w = node.w ?? tile.w;
    tile.h = node.h ?? tile.h;
  }

  queueSave();
};

const addWidget = (type: TWidgetType) => {
  const size = DEFAULT_SIZES[type];
  const id = makeId(type);

  tiles.value = [...tiles.value, { id, type, w: size.w, h: size.h, config: makeConfig(id, type) }];
  pickerOpen.value = false;
  queueSave();
};

const removeWidget = (id: string) => {
  const grid = gridRef.value?.getGrid();
  const element = grid?.getGridItems().find((item) => item.getAttribute('gs-id') === id);
  if (element) grid?.removeWidget(element, true);

  tiles.value = tiles.value.filter((item) => item.id !== id);
  queueSave();
};

const resetLayout = () => {
  gridRef.value?.getGrid()?.removeAll();
  tiles.value = defaultTiles();
  locked.value = false;
  resetOpen.value = false;
  queueSave();
};

const toggleLock = () => {
  locked.value = !locked.value;
};

const onButtonPress = () => {
  appStore.setNotification({ text: translate('dashboardPreview.widgets.pressed'), timeout: 5 });
};

const onWidgetAction = (event: IWidgetActionEvent) => {
  appStore.setNotification({
    text: `${event.field}: ${String(event.value)} → ${JSON.stringify(event.command)}`,
    timeout: 5,
  });
};

watch(locked, (value) => {
  gridRef.value?.getGrid()?.setStatic(value);
});

onMounted(async () => {
  await nextTick();
  isReady.value = true;
  await nextTick();

  try {
    if (storedLayout) {
      saving.value = true;
      const version = ++saveVersion;
      void persistRemote(storedLayout, version);
    } else {
      const response = await api.get<{ tiles?: unknown }>('/dashboard-preview/');
      const remote = parseLayout(isRecord(response) ? response.tiles : response);
      if (remote) {
        tiles.value = remote;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(remote));
        await nextTick();
      }
    }
  } catch (error) {
    console.warn('Dashboard preview load failed', error);
  } finally {
    isHydrating = false;
    gridRef.value?.getGrid()?.setStatic(locked.value);
  }
});

onBeforeUnmount(() => {
  if (saveTimer) clearTimeout(saveTimer);
});
</script>

<template>
  <main class="max-w-(--breakpoint-2xl) flex-auto p-4 md:p-6">
    <VBreadcrumb
      :items="[{ name: t('common.home'), path: '/' }, { name: t('dashboardPreview.title') }]"
      class="mb-6"
    />

    <div class="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div class="min-w-0">
        <h1 class="text-2xl font-semibold text-gray-dark-40 dark:text-white">
          {{ t('dashboardPreview.title') }}
        </h1>
        <p class="mt-2 max-w-2xl text-sm text-gray-dark-25 dark:text-gray-main">
          {{ t('dashboardPreview.subtitle') }}
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <VBadge color="green" variant="soft">{{ t('dashboardPreview.demo') }}</VBadge>
        <VBadge color="gray" variant="soft">{{ t('dashboardPreview.tilesCount', { count: tilesCount }) }}</VBadge>
        <span
          class="text-xs"
          :class="serverError ? 'text-red-600 dark:text-red-400' : 'text-gray-main dark:text-gray-dark-25'"
        >
          {{ serverError ? t('dashboardPreview.serverError') : saving ? t('dashboardPreview.saving') : t('dashboardPreview.saved') }}
        </span>

        <VButton
          type="icon"
          color="gray"
          :aria-label="t('dashboardPreview.add')"
          :title="t('dashboardPreview.add')"
          @click="pickerOpen = true"
        >
          <VIcon name="add" class="size-5" />
        </VButton>
        <VButton
          type="icon"
          color="gray"
          :aria-label="locked ? t('dashboardPreview.unlock') : t('dashboardPreview.lock')"
          :title="locked ? t('dashboardPreview.unlock') : t('dashboardPreview.lock')"
          @click="toggleLock"
        >
          <VIcon :name="locked ? 'lock' : 'lock-open'" class="size-5" />
        </VButton>
        <VButton
          type="icon"
          color="gray"
          :aria-label="t('dashboardPreview.reset')"
          :title="t('dashboardPreview.reset')"
          @click="resetOpen = true"
        >
          <VIcon name="refresh" class="size-5" />
        </VButton>
      </div>
    </div>

    <p class="mb-3 text-xs text-gray-main dark:text-gray-dark-25">
      {{ t('dashboardPreview.dragHint') }}
    </p>

    <GridStackComponent ref="grid" :options="gridOptions" @change="onChange">
      <template v-if="isReady">
        <GridStackItem
          v-for="tile of tiles"
          :id="tile.id"
          :key="tile.id"
          :options="itemOptions(tile)"
        >
          <div class="relative h-full">
            <WidgetHost
              :definition="DEFINITIONS[tile.type]"
              :config="tile.config"
              :context="demoContext"
              :widget-config="widgetConfigFor(tile)"
              :t="translate"
              :locale="locale"
              :editable="!locked"
              @update:config="updateConfig(tile, $event)"
              @press="onButtonPress"
              @action="onWidgetAction"
            />

            <div v-if="!locked" class="absolute bottom-1 right-1 z-10">
              <VButton
                type="icon"
                size="xs"
                color="red"
                variant="soft"
                :aria-label="t('dashboardPreview.remove')"
                :title="t('dashboardPreview.remove')"
                @click="removeWidget(tile.id)"
              >
                <VIcon name="close" class="size-3" />
              </VButton>
            </div>
          </div>
        </GridStackItem>
      </template>
    </GridStackComponent>

    <VDialog v-if="pickerOpen" :title="t('dashboardPreview.addTitle')" size="lg" @close="pickerOpen = false">
      <div class="grid gap-2 sm:grid-cols-2">
        <VCard
          v-for="item of widgetList"
          :key="item.type"
          as="button"
          variant="outline"
          padding="lg"
          hover
          class="w-full text-left"
          @click="addWidget(item.type)"
        >
          <span class="flex items-start gap-3">
            <span class="grid size-10 shrink-0 place-items-center rounded-md bg-cyan-main/10 text-cyan-main">
              <VIcon :name="item.definition.icon" class="size-5" />
            </span>
            <span class="min-w-0">
              <span class="block text-sm font-semibold text-gray-dark-40 dark:text-white">{{ item.label }}</span>
              <span class="mt-1 block text-xs leading-relaxed text-gray-dark-25 dark:text-gray-main">
                {{ item.text }}
              </span>
            </span>
          </span>
        </VCard>
      </div>
    </VDialog>

    <VDialog v-if="resetOpen" :title="t('dashboardPreview.reset')" size="sm" @close="resetOpen = false">
      <p class="text-sm leading-relaxed text-gray-dark-25 dark:text-gray-light-10">
        {{ t('dashboardPreview.resetConfirm') }}
      </p>
      <div class="mt-4 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" size="sm" @click="resetOpen = false">
          {{ t('common.cancel') }}
        </VButton>
        <VButton color="red" size="sm" @click="resetLayout">
          {{ t('dashboardPreview.reset') }}
        </VButton>
      </div>
    </VDialog>
  </main>
</template>
