<template>
  <div>
    <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-3">
          <h1>{{ t('builder.title') }}</h1>
          <VBadge color="amber" variant="soft">{{ t('builder.prototypeBadge') }}</VBadge>
        </div>
        <p class="mt-2 max-w-3xl text-sm text-gray-dark-25 dark:text-gray-main">
          {{ t('builder.subtitle') }}
        </p>
        <p class="mt-2 max-w-3xl text-xs text-gray-dark-25 dark:text-gray-main">
          {{ t('builder.prototypeNotice') }}
        </p>
      </div>
    </div>

    <div class="grid grid-cols-1 gap-4 xl:grid-cols-3 xl:items-start">
      <div class="flex min-w-0 flex-col gap-4 xl:col-span-2">
        <VCard
          variant="glass"
          padding="lg"
          :title="t('builder.sections.version.title')"
          :subtitle="t('builder.sections.version.subtitle')"
        >
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <VCard
              v-for="item in VERSIONS"
              :key="item.version"
              as="button"
              type="button"
              variant="outline"
              padding="lg"
              hover
              class="w-full text-left"
              :tone="selectedVersion === item.version ? 'info' : 'default'"
              :aria-pressed="selectedVersion === item.version"
              @click="onSelectVersion(item.version)"
            >
              <span class="flex items-start justify-between gap-3">
                <span class="block min-w-0">
                  <span class="block text-base font-semibold text-gray-dark-40 dark:text-white">v{{ item.version }}</span>
                  <span class="mt-1 block text-xs text-gray-dark-25 dark:text-gray-main">
                    {{ t(`builder.versions.${item.key}.date`) }}
                  </span>
                </span>
                <VBadge :color="item.key === 'current' ? 'green' : 'gray'" size="sm" variant="soft">
                  {{ t(`builder.versions.${item.key}.label`) }}
                </VBadge>
              </span>
            </VCard>
          </div>
        </VCard>

        <VCard
          variant="glass"
          padding="lg"
          :title="t('builder.sections.board.title')"
          :subtitle="t('builder.sections.board.subtitle')"
        >
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <VCard
              v-for="board in BOARDS"
              :key="board.id"
              as="button"
              type="button"
              variant="outline"
              padding="lg"
              hover
              class="w-full text-left"
              :tone="selectedBoard.id === board.id ? 'info' : 'default'"
              :aria-pressed="selectedBoard.id === board.id"
              @click="onSelectBoard(board.id)"
            >
              <span class="block">
                <span class="flex items-start justify-between gap-2">
                  <span class="block min-w-0">
                    <span class="block text-base font-semibold text-gray-dark-40 dark:text-white">
                      {{ t(`builder.boards.${board.id}.name`) }}
                    </span>
                    <span class="mt-1 block text-xs text-gray-dark-25 dark:text-gray-main">
                      {{ t(`builder.boards.${board.id}.mcu`) }}
                    </span>
                  </span>
                  <VIcon name="ram" class="size-5 shrink-0 text-cyan-main" />
                </span>
                <span class="mt-3 block text-xs text-gray-dark-25 dark:text-gray-main">
                  {{ t('builder.sections.board.flash') }}: {{ t(`builder.boards.${board.id}.flash`) }}
                </span>
                <span class="mt-3 flex flex-wrap gap-2">
                  <VBadge v-for="tag in board.tags" :key="tag" color="gray" size="sm" variant="soft">
                    {{ t(`builder.boardTags.${tag}`) }}
                  </VBadge>
                </span>
              </span>
            </VCard>
          </div>

          <p class="mt-4 flex items-start gap-2 text-xs leading-relaxed text-gray-dark-25 dark:text-gray-main">
            <VIcon name="store" class="mt-1 size-4 shrink-0 text-cyan-main" />
            <span>{{ t('builder.sections.board.catalogHint') }}</span>
          </p>
        </VCard>

        <VCard
          variant="glass"
          padding="lg"
          :title="t('builder.sections.presets.title')"
          :subtitle="t('builder.sections.presets.subtitle')"
        >
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <VCard
              v-for="preset in PRESETS"
              :key="preset.id"
              as="button"
              type="button"
              variant="outline"
              padding="lg"
              class="w-full text-left"
              :class="isPresetAvailable(preset) ? '' : 'cursor-not-allowed opacity-60'"
              :tone="selectedPreset === preset.id ? 'info' : 'default'"
              :hover="isPresetAvailable(preset)"
              :disabled="!isPresetAvailable(preset)"
              :aria-pressed="selectedPreset === preset.id"
              @click="onSelectPreset(preset)"
            >
              <span class="block">
                <span class="flex items-start justify-between gap-2">
                  <span class="block text-sm font-semibold text-gray-dark-40 dark:text-white">
                    {{ t(`builder.presets.${preset.id}.name`) }}
                  </span>
                  <VIcon v-if="selectedPreset === preset.id" name="check" class="size-4 shrink-0 text-cyan-main" />
                </span>
                <span class="mt-1 block text-xs leading-relaxed text-gray-dark-25 dark:text-gray-main">
                  {{ t(`builder.presets.${preset.id}.description`) }}
                </span>
                <span v-if="!isPresetAvailable(preset)" class="mt-2 block text-xs text-amber-main">
                  {{ presetUnavailableReason(preset) }}
                </span>
              </span>
            </VCard>
          </div>
        </VCard>

        <VCard
          variant="glass"
          padding="lg"
          :title="t('builder.sections.modules.title')"
          :subtitle="t('builder.sections.modules.subtitle')"
        >
          <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <VCard
              v-for="module in MODULES"
              :key="module.id"
              variant="outline"
              padding="lg"
              :tone="isModuleSelected(module.id) ? 'info' : 'default'"
              :disabled="!isModuleAvailable(module.id)"
              :class="isModuleAvailable(module.id) ? '' : 'opacity-60'"
            >
              <div class="flex items-start gap-3">
                <VCheckbox
                  :model-value="isModuleSelected(module.id)"
                  :disabled="!isModuleAvailable(module.id)"
                  @update:model-value="onToggleModule(module.id, $event)"
                />
                <div class="min-w-0 flex-1">
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-sm font-semibold text-gray-dark-40 dark:text-white">
                      {{ t(`builder.modules.${module.id}.name`) }}
                    </span>
                    <VBadge color="gray" size="sm" variant="soft">
                      {{ t(`builder.moduleCategories.${module.category}`) }}
                    </VBadge>
                  </div>
                  <p class="mt-1 text-xs leading-relaxed text-gray-dark-25 dark:text-gray-main">
                    {{ t(`builder.modules.${module.id}.description`) }}
                  </p>
                  <p v-if="!isModuleAvailable(module.id)" class="mt-2 text-xs text-amber-main">
                    {{ t(`builder.modules.${module.id}.unavailable`) }}
                  </p>
                </div>
              </div>
            </VCard>
          </div>
        </VCard>

        <VCard
          variant="glass"
          padding="lg"
          :title="t('builder.sections.params.title')"
          :subtitle="t('builder.sections.params.subtitle')"
        >
          <div class="grid grid-cols-1 gap-4 md:grid-cols-2">
            <VTextField
              v-model="deviceName"
              :label="t('builder.sections.params.deviceName')"
              :placeholder="t('builder.sections.params.deviceNamePlaceholder')"
              hide-message
            />
            <div class="flex flex-col gap-1">
              <VSelect
                :model-value="profileLabel"
                :items="profileOptions"
                :label="t('builder.sections.params.scriptProfile')"
                hide-message
                @change="onProfileChange"
              />
              <p class="text-xs text-gray-dark-25 dark:text-gray-main">
                {{ t('builder.sections.params.scriptProfileHint') }}
              </p>
            </div>
          </div>

          <div class="mt-4">
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
              {{ t('builder.sections.params.webLocales') }}
            </p>
            <p class="mt-1 text-xs text-gray-dark-25 dark:text-gray-main">
              {{ t('builder.sections.params.webLocalesHint') }}
            </p>
            <div class="mt-3 flex flex-wrap items-center gap-4">
              <VCheckbox
                :model-value="isRuEnabled"
                @update:model-value="isRuEnabled = $event"
              >
                {{ t('builder.sections.params.localeRu') }}
              </VCheckbox>
              <VCheckbox
                :model-value="isEnEnabled"
                @update:model-value="isEnEnabled = $event"
              >
                {{ t('builder.sections.params.localeEn') }}
              </VCheckbox>
            </div>
          </div>

          <VCard class="mt-4" variant="outline" padding="none">
            <details>
              <summary class="flex cursor-pointer list-none items-center justify-between gap-3 p-4 text-sm font-semibold text-gray-dark-40 dark:text-white">
                <span>{{ t('builder.sections.params.advancedTitle') }}</span>
                <VIcon name="chevron-down" class="size-4 shrink-0 text-gray-main" />
              </summary>
              <div class="border-t border-gray-light-10/70 p-4 dark:border-white/10">
                <p class="text-xs leading-relaxed text-gray-dark-25 dark:text-gray-main">
                  {{ t('builder.sections.params.advancedHint') }}
                </p>
                <div class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  <VTextField v-model="advanced.serialRx" :label="t('builder.sections.params.serialRx')" hide-message />
                  <VTextField v-model="advanced.serialTx" :label="t('builder.sections.params.serialTx')" hide-message />
                  <VTextField v-model="advanced.usbTx" :label="t('builder.sections.params.usbTx')" hide-message />
                  <VTextField v-model="advanced.usbRx" :label="t('builder.sections.params.usbRx')" hide-message />
                  <VTextField v-model="advanced.usbEn" :label="t('builder.sections.params.usbEn')" hide-message />
                  <VTextField v-model="advanced.usbBoot" :label="t('builder.sections.params.usbBoot')" hide-message />
                  <VTextField v-model="advanced.ethernetPhy" :label="t('builder.sections.params.ethernetPhy')" hide-message />
                </div>
              </div>
            </details>
          </VCard>
        </VCard>
      </div>

      <aside class="min-w-0 xl:sticky xl:top-6 xl:col-span-1">
        <VCard variant="glass" padding="lg" :title="t('builder.summary.title')">
          <template #header>
            <VBadge color="amber" size="sm" variant="soft">{{ t('builder.prototypeBadge') }}</VBadge>
          </template>

          <div class="flex flex-col gap-4">
            <dl class="space-y-3">
              <div class="flex items-start justify-between gap-3">
                <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('builder.summary.version') }}</dt>
                <dd class="text-right text-sm font-medium text-gray-dark-40 dark:text-white">v{{ selectedVersion }}</dd>
              </div>
              <div class="flex items-start justify-between gap-3">
                <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('builder.summary.board') }}</dt>
                <dd class="text-right text-sm font-medium text-gray-dark-40 dark:text-white">{{ selectedBoardLabel }}</dd>
              </div>
              <div class="flex items-start justify-between gap-3">
                <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('builder.summary.preset') }}</dt>
                <dd class="text-right text-sm font-medium text-gray-dark-40 dark:text-white">{{ selectedPresetLabel }}</dd>
              </div>
              <div class="flex items-start justify-between gap-3">
                <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('builder.summary.deviceName') }}</dt>
                <dd class="max-w-48 break-words text-right font-mono text-xs text-gray-dark-40 dark:text-white">
                  {{ deviceName || t('builder.summary.emptyDeviceName') }}
                </dd>
              </div>
            </dl>

            <div>
              <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
                {{ t('builder.summary.modules') }}
              </p>
              <div v-if="selectedModules.length" class="mt-2 flex flex-wrap gap-2">
                <VBadge
                  v-for="moduleId in selectedModules"
                  :key="moduleId"
                  color="cyan"
                  size="sm"
                  variant="soft"
                >
                  {{ t(`builder.modules.${moduleId}.name`) }}
                </VBadge>
              </div>
              <p v-else class="mt-2 text-xs text-gray-dark-25 dark:text-gray-main">
                {{ t('builder.summary.noModules') }}
              </p>
            </div>

            <VCard variant="outline" padding="none">
              <div class="flex flex-col gap-3 p-4">
                <div class="flex items-center justify-between gap-2">
                  <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
                    {{ t('builder.summary.estimate') }}
                  </p>
                  <VBadge color="amber" size="sm" variant="soft">
                    {{ t('builder.summary.preliminary') }}
                  </VBadge>
                </div>
                <dl class="space-y-2">
                  <div class="flex items-center justify-between gap-3">
                    <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('builder.summary.flash') }}</dt>
                    <dd class="font-mono text-xs text-gray-dark-40 dark:text-white">
                      {{ t('builder.summary.flashValue', { value: estimate.flashKb, total: selectedBoard.flashKb }) }}
                    </dd>
                  </div>
                  <div class="flex items-center justify-between gap-3">
                    <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('builder.summary.ram') }}</dt>
                    <dd class="font-mono text-xs text-gray-dark-40 dark:text-white">
                      {{ t('builder.summary.sizeValue', { value: estimate.ramKb }) }}
                    </dd>
                  </div>
                  <div class="flex items-center justify-between gap-3">
                    <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('builder.summary.littlefs') }}</dt>
                    <dd class="font-mono text-xs text-gray-dark-40 dark:text-white">
                      {{ t('builder.summary.sizeValue', { value: estimate.littlefsKb }) }}
                    </dd>
                  </div>
                </dl>
                <p class="text-xs leading-relaxed text-gray-dark-25 dark:text-gray-main">
                  {{ t('builder.summary.estimateHint') }}
                </p>
              </div>
            </VCard>

            <div>
              <div class="mb-2 flex items-center justify-between gap-2">
                <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
                  {{ t('builder.summary.configPreview') }}
                </p>
                <VBadge color="cyan" size="sm" variant="soft">{{ t('builder.summary.yamlBadge') }}</VBadge>
              </div>
              <pre class="max-h-80 overflow-auto rounded-lg border border-gray-light-10/70 bg-white/50 p-4 font-mono text-xs leading-relaxed text-gray-dark-30 dark:border-white/10 dark:bg-night-main/60 dark:text-gray-light-10">{{ yamlPreview }}</pre>
            </div>

            <div class="flex flex-col gap-2">
              <VButton color="blue" block :disabled="true" :title="t('builder.summary.buildDisabled')">
                {{ t('builder.summary.build') }}
              </VButton>
              <VButton variant="outline" color="gray" block :disabled="true" :title="t('builder.summary.downloadDisabled')">
                {{ t('builder.summary.downloadConfig') }}
              </VButton>
              <p class="text-center text-xs text-amber-main">
                {{ t('builder.summary.buildDisabled') }}
              </p>
            </div>
          </div>
        </VCard>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VBadge, VButton, VCard, VCheckbox, VIcon, VSelect, VTextField } from 'vuesp-components/components';

import {
  BOARDS,
  DEFAULT_ADVANCED,
  DEFAULT_BOARD,
  DEFAULT_DEVICE_NAME,
  DEFAULT_PRESET,
  DEFAULT_PROFILE,
  DEFAULT_VERSION,
  MODULES,
  PRESETS,
  VERSIONS,
  estimateBuild,
  findBoard,
  findPreset,
  getMissingPresetModules,
  getPresetModules,
  isModuleAvailableForBoard,
  isPresetAvailableForBoard,
} from './options.ts';
import type {
  IBuilderAdvancedFields,
  IBuilderBoard,
  IBuilderEstimate,
  IBuilderPreset,
  IBuilderSelectOption,
  TBoardId,
  TFirmwareVersion,
  TLocaleCode,
  TModuleId,
  TPresetId,
  TScriptProfile,
} from './types.ts';

const SCRIPT_PROFILES: readonly TScriptProfile[] = ['basic', 'standard', 'pro'];

const { t } = useI18n();

const selectedVersion = ref<TFirmwareVersion>(DEFAULT_VERSION);
const selectedBoardId = ref<TBoardId>(DEFAULT_BOARD);
const selectedPreset = ref<TPresetId | null>(DEFAULT_PRESET);
const selectedModules = ref<TModuleId[]>(
  getPresetModules(findPreset(DEFAULT_PRESET), DEFAULT_BOARD),
);

const deviceName = ref(DEFAULT_DEVICE_NAME);
const scriptProfile = ref<TScriptProfile>(DEFAULT_PROFILE);
const isRuEnabled = ref(true);
const isEnEnabled = ref(true);
const advanced = reactive<IBuilderAdvancedFields>({ ...DEFAULT_ADVANCED });

const selectedBoard = computed<IBuilderBoard>(() => findBoard(selectedBoardId.value));

const selectedBoardLabel = computed<string>(() => t(`builder.boards.${selectedBoard.value.id}.name`));

const selectedPresetLabel = computed<string>(() =>
  selectedPreset.value
    ? t(`builder.presets.${selectedPreset.value}.name`)
    : t('builder.summary.customPreset'),
);

const profileOptions = computed<IBuilderSelectOption[]>(() =>
  SCRIPT_PROFILES.map(value => ({
    value,
    name: t(`builder.profiles.${value}`),
  })),
);

const profileLabel = computed<string>(() =>
  profileOptions.value.find(option => option.value === scriptProfile.value)?.name ?? scriptProfile.value,
);

const estimate = computed<IBuilderEstimate>(() => estimateBuild(selectedModules.value));

const isModuleSelected = (id: TModuleId): boolean => selectedModules.value.includes(id);

const isModuleAvailable = (id: TModuleId): boolean =>
  isModuleAvailableForBoard(id, selectedBoard.value.id);

const isPresetAvailable = (preset: IBuilderPreset): boolean =>
  isPresetAvailableForBoard(preset, selectedBoard.value.id);

const presetUnavailableReason = (preset: IBuilderPreset): string => {
  const modules = getMissingPresetModules(preset, selectedBoard.value.id)
    .map(id => t(`builder.modules.${id}.name`))
    .join(', ');

  return t('builder.presets.unavailableReason', {
    board: selectedBoardLabel.value,
    modules,
  });
};

const sortModules = (modules: readonly TModuleId[]): TModuleId[] => {
  const selected = new Set(modules);
  return MODULES.filter(module => selected.has(module.id)).map(module => module.id);
};

const moduleSignature = (modules: readonly TModuleId[]): string => [...modules].sort().join('|');

const findMatchingPreset = (boardId: TBoardId, modules: readonly TModuleId[]): TPresetId | null => {
  const current = moduleSignature(modules);
  const match = PRESETS.find(preset => moduleSignature(getPresetModules(preset, boardId)) === current);
  return match?.id ?? null;
};

const onSelectVersion = (version: TFirmwareVersion): void => {
  selectedVersion.value = version;
};

const onSelectBoard = (id: TBoardId): void => {
  if (id === selectedBoardId.value) return;
  selectedBoardId.value = id;

  const preset = selectedPreset.value ? findPreset(selectedPreset.value) : null;
  if (preset && isPresetAvailableForBoard(preset, id)) {
    selectedModules.value = getPresetModules(preset, id);
    return;
  }

  selectedPreset.value = null;
  selectedModules.value = sortModules(
    selectedModules.value.filter(moduleId => isModuleAvailableForBoard(moduleId, id)),
  );
};

const onSelectPreset = (preset: IBuilderPreset): void => {
  if (!isPresetAvailable(preset)) return;
  selectedPreset.value = preset.id;
  selectedModules.value = getPresetModules(preset, selectedBoard.value.id);
};

const onToggleModule = (id: TModuleId, value: boolean): void => {
  if (!isModuleAvailable(id)) return;

  const next = value
    ? [...selectedModules.value, id]
    : selectedModules.value.filter(moduleId => moduleId !== id);

  selectedModules.value = sortModules(next);
  selectedPreset.value = findMatchingPreset(selectedBoard.value.id, selectedModules.value);
};

const isScriptProfile = (value: string): value is TScriptProfile =>
  (SCRIPT_PROFILES as readonly string[]).includes(value);

const onProfileChange = (item: IBuilderSelectOption): void => {
  if (isScriptProfile(item.value)) {
    scriptProfile.value = item.value;
  }
};

const quoteYaml = (value: string): string => JSON.stringify(value);

const yamlPreview = computed<string>(() => {
  const locales: TLocaleCode[] = [];
  if (isRuEnabled.value) locales.push('ru');
  if (isEnEnabled.value) locales.push('en');

  const lines: string[] = [
    'version: 1',
    '',
    'project:',
    `  board: ${selectedBoard.value.configBoard}`,
    `  buildProfile: ${scriptProfile.value}`,
    `  firmwareVersion: ${quoteYaml(selectedVersion.value)}`,
    `  deviceName: ${quoteYaml(deviceName.value)}`,
    '',
    'features:',
    ...MODULES.map(module => `  ${module.id}: ${isModuleSelected(module.id)}`),
    '',
    'web:',
  ];

  if (locales.length) {
    lines.push('  locales:');
    for (const locale of locales) lines.push(`    - ${locale}`);
  } else {
    lines.push('  locales: []');
  }

  return lines.join('\n');
});
</script>
