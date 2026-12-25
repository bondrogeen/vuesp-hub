<template>
  <VCard :title="device.name" :subtitle="subtitle">
    <template #header>
      <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-cyan-main/10 text-cyan-main">
        <VIcon :name="deviceIcon" class="size-5" />
      </span>
    </template>

    <div class="space-y-4">
      <div v-if="device.source" class="flex flex-wrap items-center gap-2">
        <VBadge color="gray" size="sm">{{ t(`logical.source.${device.source}`) }}</VBadge>
      </div>

      <section>
        <h4 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.capabilities') }}</h4>
        <p v-if="!device.capabilities.length" class="mt-2 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('logical.noCapabilities') }}</p>
        <ul v-else class="mt-2 divide-y divide-gray-light-10/70 dark:divide-white/10">
          <li
            v-for="capability in device.capabilities"
            :key="capability.key"
            class="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
          >
            <div class="min-w-0">
              <p class="text-sm font-medium text-gray-dark-40 dark:text-white">
                {{ capability.name || capability.key }}
                <span class="ml-1 font-mono text-xs text-gray-main">{{ capability.key }}</span>
              </p>
              <p class="mt-1 text-xs text-gray-dark-25 dark:text-gray-main">
                {{ t('logical.capabilityType') }}: {{ capability.type }} · {{ t('logical.capabilityAccess') }}: {{ capability.access }}
              </p>
            </div>

            <div class="flex flex-wrap items-center justify-end gap-2">
              <span class="text-sm font-medium text-gray-dark-40 dark:text-white">{{ capabilityValue(capability) }}</span>
              <VBadge :color="statusColor(capability)" size="sm">{{ statusLabel(capability) }}</VBadge>
              <VButton
                v-if="capability.type === 'on_off' && capability.access === 'rw'"
                size="sm"
                :color="isCapabilityOn(capability) ? 'cyan' : 'gray'"
                :variant="isCapabilityOn(capability) ? 'soft' : 'outline'"
                :loading="busyCapabilityKey === capability.key"
                :disabled="Boolean(busyCapabilityKey)"
                @click="onToggleCapability(capability)"
              >
                {{ isCapabilityOn(capability) ? t('logical.turnOff') : t('logical.turnOn') }}
              </VButton>
            </div>
          </li>
        </ul>
      </section>

      <section v-if="device.bindings.length">
        <h4 class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">{{ t('logical.bindings') }}</h4>
        <ul class="mt-2 space-y-1 text-xs text-gray-dark-25 dark:text-gray-main">
          <li v-for="binding in device.bindings" :key="binding.id" class="break-words">
            <span class="font-mono">{{ binding.capabilityKey }}</span>: {{ binding.provider }} → {{ binding.deviceId }}/{{ binding.entityKey }}
          </li>
        </ul>
      </section>
    </div>

    <template #footer>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <VSwitch
          :model-value="device.expose.ha"
          :label="t('logical.exposeHa')"
          :loading="isExposeBusy"
          :disabled="isExposeBusy"
          @update:model-value="onExposeChange"
        />
        <div class="flex items-center gap-2">
          <VButton
            type="icon"
            size="sm"
            color="gray"
            variant="outline"
            :title="t('logical.edit')"
            :aria-label="t('logical.edit')"
            @click="onEdit"
          >
            <VIcon name="edit" class="size-4" />
          </VButton>
          <VButton
            type="icon"
            size="sm"
            color="red"
            variant="outline"
            :title="t('logical.remove')"
            :aria-label="t('logical.remove')"
            @click="onRemove"
          >
            <VIcon name="trash" class="size-4" />
          </VButton>
        </div>
      </div>
    </template>
  </VCard>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { VBadge, VButton, VCard, VIcon, VSwitch } from 'vuesp-components/components';

import { formatLogicalValue, toLogicalOn } from '@/utils/logical.ts';
import type { ILogicalCapability, ILogicalCapabilityState, TLogicalStateStatus } from '@/types';
import type { ILogicalDeviceCardEmits, ILogicalDeviceCardProps } from './LogicalDeviceCard.types.ts';

const { device, busyCapabilityKey, isExposeBusy = false } = defineProps<ILogicalDeviceCardProps>();
const emit = defineEmits<ILogicalDeviceCardEmits>();
const { t } = useI18n();

const deviceIcon = computed(() => device.icon || 'bulb');

const subtitle = computed(() => {
  const parts: string[] = [];
  if (device.area) parts.push(device.area);
  if (device.aliases.length) parts.push(device.aliases.join(', '));
  return parts.join(' · ');
});

const capabilityState = (capability: ILogicalCapability): ILogicalCapabilityState | undefined =>
  device.state?.[capability.key];

const isCapabilityOn = (capability: ILogicalCapability): boolean =>
  toLogicalOn(capabilityState(capability)?.value);

const capabilityValue = (capability: ILogicalCapability): string => {
  const state = capabilityState(capability);
  if (!state) return t('logical.valueUnknown');
  if (capability.type === 'on_off') {
    return toLogicalOn(state.value) ? t('logical.valueOn') : t('logical.valueOff');
  }
  const value = formatLogicalValue(state.display ?? state.value, {
    on: t('logical.valueOn'),
    off: t('logical.valueOff'),
    empty: t('logical.noValue'),
  });
  return capability.unit ? `${value} ${capability.unit}` : value;
};

const statusLabel = (capability: ILogicalCapability): string =>
  t(`logical.status.${capabilityState(capability)?.status ?? 'unknown'}`);

const statusColor = (capability: ILogicalCapability): 'gray' | 'green' | 'amber' | 'red' => {
  const status: TLogicalStateStatus = capabilityState(capability)?.status ?? 'unknown';
  if (status === 'live') return 'green';
  if (status === 'stale') return 'amber';
  if (status === 'error') return 'red';
  return 'gray';
};

const onToggleCapability = (capability: ILogicalCapability): void => {
  if (busyCapabilityKey) return;
  emit('action', device, capability, !isCapabilityOn(capability));
};

const onExposeChange = (value: boolean): void => {
  if (isExposeBusy) return;
  emit('expose', device, value);
};

const onEdit = (): void => emit('edit', device);

const onRemove = (): void => emit('remove', device);
</script>
