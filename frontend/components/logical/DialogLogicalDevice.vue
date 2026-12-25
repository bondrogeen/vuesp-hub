<template>
  <VDialog :title="dialogTitle" size="lg" @close="onClose">
    <div class="space-y-5">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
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

      <VSwitch
        v-model="form.exposeHa"
        :label="t('logical.exposeHa')"
        :description="t('logical.exposeHaHint')"
      />

      <section>
        <h4 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.capabilities') }}</h4>
        <p v-if="isCreate" class="mt-2 text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.defaultCapabilityHint') }}</p>
        <ul class="mt-2 divide-y divide-gray-light-10/70 dark:divide-white/10">
          <li
            v-for="capability in capabilities"
            :key="capability.key"
            class="flex flex-wrap items-start justify-between gap-3 py-2 first:pt-0 last:pb-0"
          >
            <div class="min-w-0">
              <p class="text-sm font-medium text-gray-dark-40 dark:text-white">
                {{ capability.name || capability.key }}
                <span class="ml-1 font-mono text-xs text-gray-main">{{ capability.key }}</span>
              </p>
              <p class="mt-1 text-xs text-gray-dark-25 dark:text-gray-main">
                {{ t('logical.capabilityType') }}: {{ capability.type }} · {{ t('logical.capabilityAccess') }}: {{ capability.access }}
              </p>
              <p v-if="device" class="mt-1 text-xs text-gray-dark-25 dark:text-gray-main">
                {{ t('logical.capabilityState') }}: {{ capabilityStateValue(capability) }} · {{ capabilityStatus(capability) }}
              </p>
              <p
                v-if="testFeedback?.capabilityKey === capability.key"
                class="mt-1 text-xs"
                :class="testFeedback.isError ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'"
              >
                {{ testFeedback.text }}
              </p>
            </div>
            <VButton
              v-if="device && capability.type === 'on_off' && capability.access === 'rw'"
              size="sm"
              color="gray"
              variant="outline"
              :loading="testingKey === capability.key"
              :disabled="Boolean(testingKey)"
              :title="t('logical.testOnOff')"
              :aria-label="t('logical.testOnOff')"
              @click="testCapability(capability)"
            >
              <VIcon name="play-circle" class="mr-1 size-4" />
              {{ t('logical.testOnOff') }}
            </VButton>
          </li>
        </ul>
      </section>

      <section>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.bindings') }}</h4>
          <VButton
            size="sm"
            color="gray"
            variant="outline"
            :disabled="!capabilities.length"
            @click="onAddBinding"
          >
            <VIcon name="add" class="mr-1 size-4" />
            {{ t('logical.addBinding') }}
          </VButton>
        </div>

        <p v-if="!rawOptions.length" class="mt-2 text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.noRawEntities') }}</p>
        <p v-if="!bindings.length" class="mt-2 text-xs text-gray-dark-25 dark:text-gray-main">{{ t('logical.bindingsEmpty') }}</p>

        <div v-else class="mt-3 space-y-3">
          <VCard v-for="(binding, index) in bindings" :key="binding.id" variant="outline" padding="lg">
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
            <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
              <p class="min-w-0 flex-1 break-words text-xs text-gray-dark-25 dark:text-gray-main">{{ rawPreviewLabel(binding) }}</p>
              <VButton
                type="icon"
                size="sm"
                color="red"
                variant="ghost"
                :title="t('logical.removeBinding')"
                :aria-label="t('logical.removeBinding')"
                @click="onRemoveBinding(index)"
              >
                <VIcon name="trash" class="size-4" />
              </VButton>
            </div>
          </VCard>
        </div>
      </section>

      <VAlert v-if="formError || saveError" variant="error" :title="formError || saveError" />
    </div>

    <div class="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
      <div>
        <VButton
          v-if="device"
          color="red"
          variant="outline"
          :disabled="isSaving"
          @click="onRemoveClick"
        >
          {{ t('logical.remove') }}
        </VButton>
      </div>
      <div class="flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isSaving" @click="onClose">{{ t('common.cancel') }}</VButton>
        <VButton color="blue" :loading="isSaving" :disabled="isSaving" @click="onSaveClick">{{ t('logical.save') }}</VButton>
      </div>
    </div>
  </VDialog>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { ICON_NAMES, VAlert, VButton, VCard, VDialog, VIcon, VSelect, VSwitch, VTextField } from 'vuesp-components/components';

import { api } from '@/utils/helpers.ts';
import {
  buildRawEntityOptions,
  createLogicalUuid,
  formatLogicalAliases,
  formatLogicalValue,
  parseLogicalAliases,
  rawEntityRefKey,
  slugifyLogicalName,
  toLogicalOn,
} from '@/utils/logical.ts';
import type {
  ILogicalActionResult,
  ILogicalBinding,
  ILogicalCapability,
  ILogicalDevice,
  ILogicalRawEntityOption,
  TLogicalActionStatus,
  TLogicalBindingDirection,
} from '@/types';
import type {
  IDialogLogicalDeviceEmits,
  IDialogLogicalDeviceProps,
  ILogicalCapabilityOption,
  ILogicalDirectionOption,
  ILogicalIconOption,
} from './DialogLogicalDevice.types.ts';

const LOGICAL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;

const { device = null, rawDevices = [], isSaving = false, saveError = '' } = defineProps<IDialogLogicalDeviceProps>();
const emit = defineEmits<IDialogLogicalDeviceEmits>();
const { t } = useI18n();

const isCreate = computed(() => !device);
const dialogTitle = computed(() => (isCreate.value ? t('logical.addDevice') : t('logical.editDevice')));

const form = reactive({
  name: device?.name ?? '',
  logicalId: device?.logicalId ?? '',
  area: device?.area ?? '',
  aliasesText: device ? formatLogicalAliases(device.aliases) : '',
  icon: device?.icon || 'bulb',
  exposeHa: device?.expose.ha ?? true,
});

const isLogicalIdTouched = ref(Boolean(device));
const formError = ref('');

const bindings = ref<ILogicalBinding[]>(
  device
    ? device.bindings.map(binding => ({
        ...binding,
        transform: binding.transform ? { ...binding.transform } : undefined,
      }))
    : [],
);

const defaultPowerCapability = computed<ILogicalCapability>(() => ({
  key: 'power',
  name: t('logical.defaultPowerName'),
  type: 'on_off',
  access: 'rw',
}));

const capabilities = computed<ILogicalCapability[]>(() =>
  device ? device.capabilities : [defaultPowerCapability.value],
);

const iconOptions = computed<ILogicalIconOption[]>(() => {
  const names: string[] = [...ICON_NAMES];
  if (form.icon && !names.includes(form.icon)) names.unshift(form.icon);
  return names.map(name => ({ name, value: name }));
});

const capabilityOptions = computed<ILogicalCapabilityOption[]>(() =>
  capabilities.value.map(capability => ({
    name: `${capability.name || capability.key} (${capability.key})`,
    value: capability.key,
  })),
);

const directionOptions = computed<ILogicalDirectionOption[]>(() => [
  { name: t('logical.direction.read'), value: 'read' },
  { name: t('logical.direction.write'), value: 'write' },
  { name: t('logical.direction.both'), value: 'both' },
]);

const rawOptions = computed<ILogicalRawEntityOption[]>(() => buildRawEntityOptions(rawDevices));
const rawOptionMap = computed(() => new Map(rawOptions.value.map(option => [option.value, option])));

const capabilityLabel = (key: string): string =>
  capabilityOptions.value.find(option => option.value === key)?.name ?? key;

const directionLabel = (direction: TLogicalBindingDirection): string => t(`logical.direction.${direction}`);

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
  const value = formatLogicalValue(option.entity.value, {
    on: t('logical.valueOn'),
    off: t('logical.valueOff'),
    empty: t('logical.noValue'),
  });
  let status = t('logical.rawReadOnly');
  if (option.entity.available === false) status = t('logical.rawUnavailable');
  else if (option.entity.writable) status = t('logical.rawWritable');
  return `${t('logical.rawValue')}: ${value} · ${status}`;
};

const capabilityState = (capability: ILogicalCapability) => device?.state?.[capability.key];

const capabilityStateValue = (capability: ILogicalCapability): string => {
  const state = capabilityState(capability);
  if (!state) return t('logical.valueUnknown');
  if (capability.type === 'on_off') {
    return toLogicalOn(state.value) ? t('logical.valueOn') : t('logical.valueOff');
  }
  return formatLogicalValue(state.display ?? state.value, {
    on: t('logical.valueOn'),
    off: t('logical.valueOff'),
    empty: t('logical.noValue'),
  });
};

const capabilityStatus = (capability: ILogicalCapability): string =>
  t(`logical.status.${capabilityState(capability)?.status ?? 'unknown'}`);

const onNameInput = (value: string): void => {
  form.name = value;
  if (!device && !isLogicalIdTouched.value) form.logicalId = slugifyLogicalName(value);
};

const onLogicalIdInput = (value: string): void => {
  isLogicalIdTouched.value = true;
  form.logicalId = value;
};

const onIconChange = (item: ILogicalIconOption): void => {
  form.icon = item.value;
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

const onAddBinding = (): void => {
  const firstCapability = capabilities.value[0];
  bindings.value.push({
    id: createLogicalUuid(),
    capabilityKey: firstCapability?.key ?? '',
    direction: firstCapability?.access === 'r' ? 'read' : 'both',
    provider: 'vuesp',
    deviceId: '',
    entityKey: '',
    transform: { kind: 'none' },
  });
};

const onRemoveBinding = (index: number): void => {
  bindings.value.splice(index, 1);
};

const testingKey = ref('');
const testFeedback = ref<{ capabilityKey: string; text: string; isError: boolean } | null>(null);

const testCapability = async (capability: ILogicalCapability): Promise<void> => {
  const currentDevice = device;
  if (!currentDevice || testingKey.value) return;

  const currentValue = currentDevice.state?.[capability.key]?.value;
  const nextValue = !toLogicalOn(currentValue);
  testingKey.value = capability.key;
  testFeedback.value = null;

  try {
    const result = await api.post<ILogicalActionResult>('/logical/actions', {
      body: JSON.stringify({
        logicalId: currentDevice.logicalId,
        capability: capability.key,
        value: nextValue,
        requestId: createLogicalUuid(),
      }),
    });
    const status: TLogicalActionStatus = result?.status ?? 'failed';
    const isError = status === 'failed' || status === 'timeout' || status === 'partial';
    const text = result?.error?.message || t(`logical.actionStatus.${status}`);
    testFeedback.value = { capabilityKey: capability.key, text, isError };
    emit('tested');
  } catch (cause) {
    testFeedback.value = {
      capabilityKey: capability.key,
      text: cause instanceof Error ? cause.message : t('logical.errors.actionFailed'),
      isError: true,
    };
  } finally {
    testingKey.value = '';
  }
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

  const preparedBindings: ILogicalBinding[] = [];
  for (const binding of bindings.value) {
    if (!binding.capabilityKey || !binding.deviceId || !binding.entityKey) {
      formError.value = t('logical.errors.bindingIncomplete');
      return null;
    }
    preparedBindings.push({
      ...binding,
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
    capabilities: device ? device.capabilities : [defaultPowerCapability.value],
    bindings: preparedBindings,
    expose: { ...(device?.expose ?? {}), ha: form.exposeHa },
    source: device?.source ?? 'manual',
  };
};

const onSaveClick = (): void => {
  if (isSaving) return;
  const payload = buildPayload();
  if (!payload) return;
  emit('save', payload, isCreate.value);
};

const onClose = (): void => {
  if (isSaving) return;
  emit('close');
};

const onRemoveClick = (): void => {
  if (!device || isSaving) return;
  emit('remove', device);
};
</script>
