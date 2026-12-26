<template>
  <VCard padding="lg">
    <div class="space-y-5">
      <header class="flex flex-wrap items-start justify-between gap-3">
        <div class="flex min-w-0 items-start gap-3">
          <span class="grid size-10 shrink-0 place-items-center rounded-lg bg-cyan-main/10 text-cyan-main">
            <VIcon :name="form.icon || 'bulb'" class="size-5" />
          </span>
          <div class="min-w-0">
            <h2 class="truncate text-lg font-semibold text-gray-dark-40 dark:text-white">{{ detailTitle }}</h2>
            <div class="mt-1 flex flex-wrap items-center gap-2">
              <VBadge color="gray" size="sm">{{ t(`logical.source.${device?.source ?? 'manual'}`) }}</VBadge>
              <VBadge v-if="form.exposeHa" color="cyan" size="sm">{{ t('logical.haBadge') }}</VBadge>
              <span v-if="device?.parentName" class="text-xs text-gray-dark-25 dark:text-gray-main">{{ device.parentName }}</span>
            </div>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <VButton size="sm" variant="outline" color="gray" :disabled="isSaving" @click="onClose">
            <VIcon name="arrow-right" class="mr-1 size-4 rotate-180" />
            {{ t('logical.back') }}
          </VButton>
          <VButton
            v-if="device && !isCreate"
            size="sm"
            variant="outline"
            color="red"
            :disabled="isSaving || isDeleting"
            @click="onRemoveClick"
          >
            <VIcon name="trash" class="mr-1 size-4" />
            {{ t('logical.remove') }}
          </VButton>
        </div>
      </header>

      <section class="space-y-3">
        <h3 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.basic') }}</h3>

        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <VTextField
            :model-value="form.name"
            :label="t('logical.fields.name')"
            :placeholder="t('logical.fields.namePlaceholder')"
            @update:model-value="onNameInput"
          />
          <VTextField
            :model-value="form.logicalId"
            :label="t('logical.fields.logicalId')"
            :message="isCreate ? t('logical.fields.logicalIdHint') : ''"
            :disabled="!isCreate"
            @update:model-value="onLogicalIdInput"
          />
          <VTextField
            v-model="form.area"
            :label="t('logical.fields.area')"
            :placeholder="t('logical.fields.areaPlaceholder')"
          />
          <VSelect
            :model-value="form.icon"
            :items="iconOptions"
            :label="t('logical.fields.icon')"
            hide-message
            @change="onIconChange"
          >
            <template #item="{ item }">
              <span class="flex items-center gap-2">
                <VIcon :name="item.value" class="size-4" />
                {{ item.name }}
              </span>
            </template>
          </VSelect>
          <VTextField
            v-model="form.aliasesText"
            class="sm:col-span-2"
            :label="t('logical.fields.aliases')"
            :message="t('logical.fields.aliasesHint')"
            :placeholder="t('logical.fields.aliasesPlaceholder')"
          />
        </div>

        <div class="space-y-2">
          <VSwitch
            v-model="form.exposeHa"
            :label="t('logical.exposeHa')"
            :description="t('logical.exposeHaHint')"
          />
          <VSwitch
            :model-value="Boolean(device?.expose.yandex)"
            disabled
            :label="t('logical.exposeYandex')"
            :description="t('logical.exposeYandexLater')"
          />
        </div>
      </section>

      <section class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.capabilities') }}</h3>
        </div>

        <div class="space-y-2">
          <p class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.templates.title') }}</p>
          <div class="flex flex-wrap gap-2">
            <VButton size="sm" variant="outline" color="gray" :disabled="isSaving" @click="onAddTemplate('switch')">
              <VIcon name="bolt" class="mr-1 size-4" />
              {{ t('logical.templates.switch') }}
            </VButton>
            <VButton size="sm" variant="outline" color="gray" :disabled="isSaving" @click="onAddTemplate('sensor')">
              <VIcon name="therm" class="mr-1 size-4" />
              {{ t('logical.templates.sensor') }}
            </VButton>
            <VButton size="sm" variant="outline" color="gray" :disabled="isSaving" @click="onAddTemplate('mode')">
              <VIcon name="script" class="mr-1 size-4" />
              {{ t('logical.templates.mode') }}
            </VButton>
          </div>
        </div>

        <p v-if="!draftCapabilities.length" class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.capabilitiesEmpty') }}</p>

        <div v-else class="space-y-3">
          <VCard v-for="(capability, index) in draftCapabilities" :key="capability.draftId" variant="outline" padding="none">
            <div class="space-y-3 p-4">
              <div class="flex flex-wrap items-start justify-between gap-2">
                <div class="min-w-0">
                  <p class="truncate text-sm font-medium text-gray-dark-40 dark:text-white">
                    {{ capability.name.trim() || capability.key.trim() || t('logical.newCapability') }}
                    <span v-if="capability.key.trim()" class="ml-1 font-mono text-xs text-gray-main">{{ capability.key.trim() }}</span>
                  </p>
                  <p v-if="device && !capability.isNew" class="mt-1 text-xs text-gray-dark-25 dark:text-gray-main">
                    {{ t('logical.capabilityState') }}: {{ capabilityStateValue(capability) }} · {{ capabilityStatus(capability) }}
                  </p>
                </div>
                <VButton
                  type="icon"
                  size="sm"
                  color="red"
                  variant="ghost"
                  :disabled="isSaving"
                  :title="t('logical.removeCapability')"
                  :aria-label="t('logical.removeCapability')"
                  @click="onRemoveCapability(index)"
                >
                  <VIcon name="trash" class="size-4" />
                </VButton>
              </div>

              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <VTextField
                  :model-value="capability.key"
                  :label="t('logical.capabilityFields.key')"
                  :disabled="!capability.isNew || isSaving"
                  hide-message
                  @update:model-value="onCapabilityKeyInput(index, $event)"
                />
                <VTextField
                  :model-value="capability.name"
                  :label="t('logical.capabilityFields.name')"
                  hide-message
                  @update:model-value="onCapabilityNameInput(index, $event)"
                />
                <VSelect
                  :model-value="capabilityTypeLabel(capability.type)"
                  :items="capabilityTypeOptions"
                  :label="t('logical.capabilityFields.type')"
                  hide-message
                  @change="onCapabilityTypeChange(index, $event)"
                />
                <VSelect
                  :model-value="capabilityAccessLabel(capability.access)"
                  :items="capabilityAccessOptions"
                  :label="t('logical.capabilityFields.access')"
                  hide-message
                  @change="onCapabilityAccessChange(index, $event)"
                />
                <VTextField
                  :model-value="capability.unit ?? ''"
                  :label="t('logical.capabilityFields.unit')"
                  hide-message
                  @update:model-value="onCapabilityUnitInput(index, $event)"
                />
              </div>

              <div v-if="capability.type === 'number'" class="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <VTextField
                  :model-value="capability.min ?? ''"
                  type="number"
                  :label="t('logical.capabilityFields.min')"
                  hide-message
                  @update:model-value="onCapabilityNumberInput(index, 'min', $event)"
                />
                <VTextField
                  :model-value="capability.max ?? ''"
                  type="number"
                  :label="t('logical.capabilityFields.max')"
                  hide-message
                  @update:model-value="onCapabilityNumberInput(index, 'max', $event)"
                />
                <VTextField
                  :model-value="capability.step ?? ''"
                  type="number"
                  :label="t('logical.capabilityFields.step')"
                  hide-message
                  @update:model-value="onCapabilityNumberInput(index, 'step', $event)"
                />
              </div>
            </div>
          </VCard>
        </div>
      </section>

      <section class="space-y-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.bindings') }}</h3>
          <VButton
            size="sm"
            color="gray"
            variant="outline"
            :disabled="!canAddBinding || isSaving"
            @click="onAddBinding"
          >
            <VIcon name="add" class="mr-1 size-4" />
            {{ t('logical.addBinding') }}
          </VButton>
        </div>

        <p v-if="!rawOptions.length" class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.noRawEntities') }}</p>
        <p v-if="!bindings.length" class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.bindingsEmpty') }}</p>

        <div v-else class="space-y-3">
          <VCard v-for="(binding, index) in bindings" :key="binding.id" variant="outline" padding="none">
            <div class="space-y-3 p-4">
              <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                <VSelect
                  :model-value="capabilityLabel(binding.capabilityKey)"
                  :items="capabilityOptions"
                  :label="t('logical.fields.capability')"
                  hide-message
                  @change="onBindingCapabilityChange(index, $event)"
                />
                <VSelect
                  :model-value="directionLabel(binding.direction)"
                  :items="directionOptions"
                  :label="t('logical.fields.direction')"
                  hide-message
                  @change="onBindingDirectionChange(index, $event)"
                />
                <VSelect
                  class="md:col-span-2"
                  :model-value="bindingRawLabel(binding)"
                  :items="rawOptions"
                  :label="t('logical.fields.source')"
                  hide-message
                  @change="onBindingRawChange(index, $event)"
                />
              </div>

              <div class="flex flex-wrap items-center justify-between gap-2">
                <p class="min-w-0 flex-1 break-words text-xs text-gray-dark-25 dark:text-gray-main">{{ rawPreviewLabel(binding) }}</p>
                <VButton
                  type="icon"
                  size="sm"
                  color="red"
                  variant="ghost"
                  :disabled="isSaving"
                  :title="t('logical.removeBinding')"
                  :aria-label="t('logical.removeBinding')"
                  @click="onRemoveBinding(index)"
                >
                  <VIcon name="trash" class="size-4" />
                </VButton>
              </div>
            </div>
          </VCard>
        </div>
      </section>

      <section class="space-y-3">
        <h3 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.testTitle') }}</h3>

        <template v-if="device && testableCapabilities.length">
          <div
            v-for="capability in testableCapabilities"
            :key="capability.draftId"
            class="flex flex-wrap items-center justify-between gap-2"
          >
            <p class="min-w-0 text-sm text-gray-dark-40 dark:text-white">
              {{ capability.name.trim() || capability.key }}
              <span class="ml-1 text-xs text-gray-dark-25 dark:text-gray-main">{{ capabilityStateValue(capability) }}</span>
            </p>
            <VButton
              size="sm"
              :color="isTestOn(capability) ? 'cyan' : 'gray'"
              :variant="isTestOn(capability) ? 'soft' : 'outline'"
              :loading="isTestBusy(capability.key)"
              :disabled="Boolean(actionBusy)"
              @click="onTestCapability(capability)"
            >
              <VIcon :name="isTestOn(capability) ? 'stop-circle' : 'play-circle'" class="mr-1 size-4" />
              {{ isTestOn(capability) ? t('logical.turnOff') : t('logical.turnOn') }}
            </VButton>
          </div>
        </template>
        <p v-else class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.testUnavailable') }}</p>
      </section>

      <VAlert v-if="formError || saveError" variant="error" :title="formError || saveError" />
    </div>

    <template #footer>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <p v-if="isCreate" class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.createHint') }}</p>
        <span v-else />
        <VButton color="blue" :loading="isSaving" :disabled="isSaving" @click="onSaveClick">{{ t('logical.save') }}</VButton>
      </div>
    </template>
  </VCard>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ICON_NAMES, VAlert, VBadge, VButton, VCard, VIcon, VSelect, VSwitch, VTextField } from 'vuesp-components/components';

import {
  buildRawEntityOptions,
  createLogicalUuid,
  formatLogicalAliases,
  formatLogicalCapabilityValue,
  formatLogicalValue,
  parseLogicalAliases,
  parseOptionalLogicalNumber,
  rawEntityRefKey,
  slugifyLogicalName,
  toLogicalOn,
} from '@/utils/logical.ts';
import type {
  ILogicalBinding,
  ILogicalCapability,
  ILogicalCapabilityState,
  ILogicalDevice,
  ILogicalRawEntityOption,
  ILogicalValueLabels,
  TLogicalBindingDirection,
  TLogicalCapabilityAccess,
  TLogicalCapabilityType,
} from '@/types';
import type {
  ILogicalCapabilityAccessOption,
  ILogicalCapabilityDraft,
  ILogicalCapabilityOption,
  ILogicalCapabilityTypeOption,
  ILogicalDeviceDetailDraftState,
  ILogicalDeviceDetailEmits,
  ILogicalDeviceDetailProps,
  ILogicalDirectionOption,
  ILogicalIconOption,
  TLogicalCapabilityNumberField,
  TLogicalCapabilityTemplate,
} from './LogicalDeviceDetail.types.ts';

const LOGICAL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
const CAPABILITY_TYPES: readonly TLogicalCapabilityType[] = ['on_off', 'number', 'sensor', 'enum', 'text', 'color'];
const CAPABILITY_ACCESSES: readonly TLogicalCapabilityAccess[] = ['r', 'rw'];

const {
  device = null,
  isCreate = false,
  rawDevices = [],
  isSaving = false,
  isDeleting = false,
  saveError = '',
  actionBusy = null,
} = defineProps<ILogicalDeviceDetailProps>();
const emit = defineEmits<ILogicalDeviceDetailEmits>();
const { t } = useI18n();

const form = reactive<ILogicalDeviceDetailDraftState>({
  name: device?.name ?? '',
  logicalId: device?.logicalId ?? '',
  area: device?.area ?? '',
  aliasesText: device ? formatLogicalAliases(device.aliases) : '',
  icon: device?.icon || 'bulb',
  exposeHa: device?.expose.ha ?? true,
});

const isLogicalIdTouched = ref(!isCreate);
const formError = ref('');

const draftCapabilities = ref<ILogicalCapabilityDraft[]>(
  (device?.capabilities ?? []).map(capability => ({
    ...capability,
    items: capability.items?.map(item => ({ ...item })),
    draftId: createLogicalUuid(),
    isNew: false,
  })),
);

const bindings = ref<ILogicalBinding[]>(
  device
    ? device.bindings.map(binding => ({
        ...binding,
        transform: binding.transform ? { ...binding.transform } : undefined,
      }))
    : [],
);

const valueLabels = computed<ILogicalValueLabels>(() => ({
  on: t('logical.valueOn'),
  off: t('logical.valueOff'),
  empty: t('logical.noValue'),
  unknown: t('logical.valueUnknown'),
}));

const detailTitle = computed(() => form.name.trim() || (isCreate ? t('logical.addDevice') : device?.name || ''));

const iconOptions = computed<ILogicalIconOption[]>(() => {
  const names: string[] = [...ICON_NAMES];
  if (form.icon && !names.includes(form.icon)) names.unshift(form.icon);
  return names.map(name => ({ name, value: name }));
});

const capabilityTypeOptions = computed<ILogicalCapabilityTypeOption[]>(() =>
  CAPABILITY_TYPES.map(type => ({ name: t(`logical.capabilityTypes.${type}`), value: type })),
);

const capabilityAccessOptions = computed<ILogicalCapabilityAccessOption[]>(() =>
  CAPABILITY_ACCESSES.map(access => ({ name: t(`logical.access.${access}`), value: access })),
);

const directionOptions = computed<ILogicalDirectionOption[]>(() => [
  { name: t('logical.direction.read'), value: 'read' },
  { name: t('logical.direction.write'), value: 'write' },
  { name: t('logical.direction.both'), value: 'both' },
]);

const capabilityOptions = computed<ILogicalCapabilityOption[]>(() =>
  draftCapabilities.value.map(capability => {
    const key = capability.key.trim();
    const name = capability.name.trim() || key || t('logical.newCapability');
    return { name: key ? `${name} (${key})` : name, value: key };
  }),
);

const canAddBinding = computed(() => draftCapabilities.value.some(capability => capability.key.trim().length > 0));

const rawOptions = computed<ILogicalRawEntityOption[]>(() => buildRawEntityOptions(rawDevices));
const rawOptionMap = computed(() => new Map(rawOptions.value.map(option => [option.value, option])));

const capabilityTypeLabel = (type: TLogicalCapabilityType): string =>
  capabilityTypeOptions.value.find(option => option.value === type)?.name ?? type;

const capabilityAccessLabel = (access: TLogicalCapabilityAccess): string =>
  capabilityAccessOptions.value.find(option => option.value === access)?.name ?? access;

const capabilityLabel = (key: string): string =>
  capabilityOptions.value.find(option => option.value === key)?.name ?? key;

const directionLabel = (direction: TLogicalBindingDirection): string => t(`logical.direction.${direction}`);

const capabilityState = (capability: ILogicalCapability): ILogicalCapabilityState | undefined =>
  device?.state?.[capability.key];

const capabilityStateValue = (capability: ILogicalCapability): string =>
  formatLogicalCapabilityValue(capability, capabilityState(capability), valueLabels.value);

const capabilityStatus = (capability: ILogicalCapability): string =>
  t(`logical.status.${capabilityState(capability)?.status ?? 'unknown'}`);

const bindingRawValue = (binding: ILogicalBinding): string =>
  binding.deviceId && binding.entityKey ? rawEntityRefKey(binding.deviceId, binding.entityKey) : '';

const bindingRawLabel = (binding: ILogicalBinding): string => {
  const key = bindingRawValue(binding);
  if (!key) return '';
  return rawOptionMap.value.get(key)?.name ?? `${binding.deviceId} → ${binding.entityKey}`;
};

const rawPreviewLabel = (binding: ILogicalBinding): string => {
  const option = rawOptionMap.value.get(bindingRawValue(binding));
  if (!option) return t('logical.rawValueMissing');
  const value = formatLogicalValue(option.entity.value, valueLabels.value);
  let status = t('logical.rawReadOnly');
  if (option.entity.available === false) status = t('logical.rawUnavailable');
  else if (option.entity.writable) status = t('logical.rawWritable');
  return `${t('logical.rawValue')}: ${value} · ${status}`;
};

const testableCapabilities = computed(() =>
  draftCapabilities.value.filter(
    capability => !capability.isNew && capability.type === 'on_off' && capability.access === 'rw',
  ),
);

const isTestOn = (capability: ILogicalCapability): boolean => toLogicalOn(capabilityState(capability)?.value);

const isTestBusy = (capabilityKey: string): boolean =>
  Boolean(actionBusy && device && actionBusy.logicalId === device.logicalId && actionBusy.capabilityKey === capabilityKey);

const onNameInput = (value: string): void => {
  form.name = value;
  if (isCreate && !isLogicalIdTouched.value) form.logicalId = slugifyLogicalName(value);
};

const onLogicalIdInput = (value: string): void => {
  isLogicalIdTouched.value = true;
  form.logicalId = value;
};

const onIconChange = (item: ILogicalIconOption): void => {
  form.icon = item.value;
};

const uniqueCapabilityKey = (base: string): string => {
  const keys = new Set(
    draftCapabilities.value
      .map(capability => capability.key.trim())
      .filter(Boolean),
  );
  if (!keys.has(base)) return base;
  let suffix = 2;
  while (keys.has(`${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
};

const onAddTemplate = (template: TLogicalCapabilityTemplate): void => {
  if (template === 'switch') {
    draftCapabilities.value.push({
      draftId: createLogicalUuid(),
      isNew: true,
      key: uniqueCapabilityKey('power'),
      name: t('logical.templates.switchName'),
      type: 'on_off',
      access: 'rw',
    });
    return;
  }
  if (template === 'sensor') {
    draftCapabilities.value.push({
      draftId: createLogicalUuid(),
      isNew: true,
      key: uniqueCapabilityKey('value'),
      name: t('logical.templates.sensorName'),
      type: 'sensor',
      access: 'r',
    });
    return;
  }
  draftCapabilities.value.push({
    draftId: createLogicalUuid(),
    isNew: true,
    key: uniqueCapabilityKey('mode'),
    name: t('logical.templates.modeName'),
    type: 'text',
    access: 'rw',
  });
};

const onCapabilityKeyInput = (index: number, value: string): void => {
  const capability = draftCapabilities.value[index];
  if (!capability || !capability.isNew) return;
  const previousKey = capability.key;
  capability.key = value;
  if (previousKey === value) return;
  for (const binding of bindings.value) {
    if (binding.capabilityKey === previousKey) binding.capabilityKey = value;
  }
};

const onCapabilityNameInput = (index: number, value: string): void => {
  const capability = draftCapabilities.value[index];
  if (capability) capability.name = value;
};

const onCapabilityUnitInput = (index: number, value: string): void => {
  const capability = draftCapabilities.value[index];
  if (capability) capability.unit = value;
};

const onCapabilityNumberInput = (index: number, field: TLogicalCapabilityNumberField, value: string): void => {
  const capability = draftCapabilities.value[index];
  if (!capability) return;
  const parsed = parseOptionalLogicalNumber(value);
  if (parsed === undefined) delete capability[field];
  else capability[field] = parsed;
};

const onCapabilityTypeChange = (index: number, item: ILogicalCapabilityTypeOption): void => {
  const capability = draftCapabilities.value[index];
  if (!capability) return;
  capability.type = item.value;
  if (capability.type !== 'number') {
    delete capability.min;
    delete capability.max;
    delete capability.step;
  }
};

const onCapabilityAccessChange = (index: number, item: ILogicalCapabilityAccessOption): void => {
  const capability = draftCapabilities.value[index];
  if (capability) capability.access = item.value;
};

const onRemoveCapability = (index: number): void => {
  const capability = draftCapabilities.value[index];
  if (!capability) return;
  draftCapabilities.value.splice(index, 1);
  const removedKey = capability.key.trim();
  if (!removedKey) return;
  bindings.value = bindings.value.filter(binding => binding.capabilityKey.trim() !== removedKey);
};

const onAddBinding = (): void => {
  const firstCapability = draftCapabilities.value.find(capability => capability.key.trim().length > 0);
  if (!firstCapability) return;
  bindings.value.push({
    id: createLogicalUuid(),
    capabilityKey: firstCapability.key.trim(),
    direction: firstCapability.access === 'r' ? 'read' : 'both',
    provider: 'vuesp',
    deviceId: '',
    entityKey: '',
    transform: { kind: 'none' },
  });
};

const onBindingCapabilityChange = (index: number, item: ILogicalCapabilityOption): void => {
  const binding = bindings.value[index];
  if (binding) binding.capabilityKey = item.value;
};

const onBindingDirectionChange = (index: number, item: ILogicalDirectionOption): void => {
  const binding = bindings.value[index];
  if (binding) binding.direction = item.value;
};

const onBindingRawChange = (index: number, item: ILogicalRawEntityOption): void => {
  const binding = bindings.value[index];
  if (!binding) return;
  binding.deviceId = item.deviceId;
  binding.entityKey = item.entityKey;
  binding.provider = item.provider;
};

const onRemoveBinding = (index: number): void => {
  bindings.value.splice(index, 1);
};

const onTestCapability = (capability: ILogicalCapability): void => {
  if (!device || actionBusy) return;
  emit('action', device, capability, !toLogicalOn(capabilityState(capability)?.value));
};

const buildCapability = (draft: ILogicalCapabilityDraft): ILogicalCapability => {
  const key = draft.key.trim();
  const capability: ILogicalCapability = {
    key,
    name: draft.name.trim() || key,
    type: draft.type,
    access: draft.access,
  };
  const unit = draft.unit?.trim();
  if (unit) capability.unit = unit;
  if (draft.type === 'number') {
    if (draft.min !== undefined) capability.min = draft.min;
    if (draft.max !== undefined) capability.max = draft.max;
    if (draft.step !== undefined) capability.step = draft.step;
  }
  if (draft.items?.length) capability.items = draft.items.map(item => ({ ...item }));
  return capability;
};

const buildPayload = (): ILogicalDevice | null => {
  formError.value = '';

  const name = form.name.trim();
  const logicalId = form.logicalId.trim();
  if (!name) {
    formError.value = t('logical.errors.nameRequired');
    return null;
  }
  if (!logicalId) {
    formError.value = t('logical.errors.logicalIdRequired');
    return null;
  }
  if (!LOGICAL_ID_PATTERN.test(logicalId)) {
    formError.value = t('logical.errors.logicalIdInvalid');
    return null;
  }
  if (!draftCapabilities.value.length) {
    formError.value = t('logical.errors.capabilitiesRequired');
    return null;
  }

  const keys = new Set<string>();
  const capabilitiesPayload: ILogicalCapability[] = [];
  for (const draft of draftCapabilities.value) {
    const key = draft.key.trim();
    if (!key) {
      formError.value = t('logical.errors.capabilityKeyRequired');
      return null;
    }
    if (keys.has(key)) {
      formError.value = t('logical.errors.capabilityKeyDuplicate');
      return null;
    }
    keys.add(key);
    capabilitiesPayload.push(buildCapability(draft));
  }

  const bindingsPayload: ILogicalBinding[] = [];
  for (const binding of bindings.value) {
    const capabilityKey = binding.capabilityKey.trim();
    if (!capabilityKey || !keys.has(capabilityKey)) {
      formError.value = t('logical.errors.bindingCapabilityMissing');
      return null;
    }
    if (!binding.deviceId || !binding.entityKey) {
      formError.value = t('logical.errors.bindingIncomplete');
      return null;
    }
    bindingsPayload.push({
      ...binding,
      capabilityKey,
      id: binding.id || createLogicalUuid(),
      transform: binding.transform ?? { kind: 'none' },
    });
  }

  return {
    logicalId,
    name,
    area: form.area.trim() || undefined,
    aliases: parseLogicalAliases(form.aliasesText),
    icon: form.icon || undefined,
    parentDeviceId: device?.parentDeviceId,
    capabilities: capabilitiesPayload,
    bindings: bindingsPayload,
    expose: { ...(device?.expose ?? {}), ha: form.exposeHa },
    source: device?.source ?? 'manual',
  };
};

const onSaveClick = (): void => {
  if (isSaving) return;
  const payload = buildPayload();
  if (!payload) return;
  emit('save', payload, isCreate);
};

const onClose = (): void => {
  if (isSaving) return;
  emit('close');
};

const onRemoveClick = (): void => {
  if (!device || isSaving || isDeleting) return;
  emit('remove', device);
};
</script>
