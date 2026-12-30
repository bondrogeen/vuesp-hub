<template>
  <VCard padding="none" class="overflow-hidden">
    <div
      v-for="(group, groupIndex) in groups"
      :key="group.key"
      :class="groupIndex > 0 ? 'border-t border-gray-light-10/70 dark:border-white/10' : ''"
    >
      <div class="flex items-center justify-between gap-2 bg-gray-light-30/60 px-3 py-1 dark:bg-white/5">
        <h3 class="truncate text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
          {{ groupLabel(group) }}
        </h3>
        <span class="shrink-0 text-xs text-gray-main">{{ t('logical.devicesCount', { count: group.devices.length }) }}</span>
      </div>

      <ul class="divide-y divide-gray-light-10/70 dark:divide-white/10">
        <li
          v-for="device in group.devices"
          :key="device.logicalId"
        >
          <div
            class="flex items-center gap-2 px-3 py-2"
            :class="isExpanded(device) ? 'bg-cyan-main/10' : 'hover:bg-gray-light-30/60 dark:hover:bg-white/5'"
          >
            <VButton
              variant="none"
              size="none"
              class="min-w-0 flex-1 text-left"
              :aria-expanded="isExpanded(device)"
              :aria-controls="isExpanded(device) ? panelId(device) : undefined"
              :title="t('logical.selectDevice', { name: device.name })"
              @click="onSelect(device)"
            >
              <span class="flex w-full min-w-0 items-center gap-2 text-left">
                <span class="grid size-8 shrink-0 place-items-center rounded-md bg-cyan-main/10 text-cyan-main">
                  <VIcon :name="device.icon || 'bulb'" class="size-4" />
                </span>

                <span class="min-w-0 flex-1">
                  <span class="flex flex-wrap items-center gap-2">
                    <span class="truncate text-sm font-medium text-gray-dark-40 dark:text-white">{{ device.name }}</span>
                    <VBadge v-if="device.source" color="gray" size="sm">{{ t(`logical.source.${device.source}`) }}</VBadge>
                    <VBadge v-if="device.expose.ha" color="cyan" size="sm">{{ t('logical.haBadge') }}</VBadge>
                  </span>

                  <span class="mt-1 block truncate text-xs text-gray-dark-25 dark:text-gray-main">{{ rowSubtitle(device) }}</span>

                  <span v-if="device.capabilities.length" class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-dark-25 dark:text-gray-main">
                    <span
                      v-for="capability in device.capabilities"
                      :key="capability.key"
                      class="inline-flex min-w-0 items-center gap-1"
                    >
                      <span class="truncate">{{ capability.name || capability.key }}</span>
                      <VBadge v-if="capability.type === 'on_off'" :color="isCapabilityOn(device, capability) ? 'green' : 'gray'" size="sm">
                        <span
                          class="size-2 shrink-0 rounded-full"
                          :class="statusDotClass(device, capability)"
                          :title="statusLabel(device, capability)"
                          role="img"
                          :aria-label="statusLabel(device, capability)"
                        />
                        {{ isCapabilityOn(device, capability) ? t('logical.valueOn') : t('logical.valueOff') }}
                      </VBadge>
                      <template v-else>
                        <span class="font-medium text-gray-dark-40 dark:text-white">{{ capabilityValue(device, capability) }}</span>
                        <span
                          class="size-2 shrink-0 rounded-full"
                          :class="statusDotClass(device, capability)"
                          :title="statusLabel(device, capability)"
                          role="img"
                          :aria-label="statusLabel(device, capability)"
                        />
                      </template>
                    </span>
                  </span>
                </span>
              </span>
            </VButton>

            <div class="flex shrink-0 items-center gap-1 sm:gap-2">
              <VButton
                v-if="quickCapability(device)"
                type="icon"
                size="sm"
                :color="quickIsOn(device) ? 'cyan' : 'gray'"
                :variant="quickIsOn(device) ? 'soft' : 'outline'"
                :loading="isQuickBusy(device)"
                :disabled="Boolean(actionBusy)"
                :title="quickIsOn(device) ? t('logical.turnOff') : t('logical.turnOn')"
                :aria-label="quickIsOn(device) ? t('logical.turnOff') : t('logical.turnOn')"
                @click.stop="onQuickToggle(device)"
              >
                <VIcon :name="quickIsOn(device) ? 'stop-circle' : 'play-circle'" class="size-4" />
              </VButton>
              <VButton
                type="icon"
                size="sm"
                color="gray"
                variant="ghost"
                :aria-expanded="isExpanded(device)"
                :aria-controls="panelId(device)"
                :aria-label="t('logical.settings', { name: device.name })"
                :title="t('logical.settings', { name: device.name })"
                @click.stop="onToggle(device)"
              >
                <VIcon name="chevron-down" class="size-5 transition-transform" :class="{ 'rotate-180': isExpanded(device) }" />
              </VButton>
            </div>
          </div>

          <div
            v-if="isExpanded(device)"
            :id="panelId(device)"
            class="border-t border-gray-light-10/60 bg-gray-light-30/40 px-3 py-3 sm:px-4 dark:border-white/5 dark:bg-white/5"
          >
            <slot name="details" :device="device" />
          </div>
        </li>
      </ul>
    </div>
  </VCard>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { VBadge, VButton, VCard, VIcon } from 'vuesp-components/components';

import {
  formatLogicalCapabilityValue,
  logicalStatusTone,
  toLogicalOn,
} from '@/utils/logical.ts';
import type {
  ILogicalCapability,
  ILogicalCapabilityState,
  ILogicalDeviceGroup,
  ILogicalDeviceView,
  ILogicalValueLabels,
} from '@/types';
import type {
  ILogicalDeviceListEmits,
  ILogicalDeviceListProps,
  ILogicalDeviceListSlots,
} from './LogicalDeviceList.types.ts';

const { groups, expandedId = null, actionBusy = null } = defineProps<ILogicalDeviceListProps>();
const emit = defineEmits<ILogicalDeviceListEmits>();
defineSlots<ILogicalDeviceListSlots>();
const { t } = useI18n();

const valueLabels = computed<ILogicalValueLabels>(() => ({
  on: t('logical.valueOn'),
  off: t('logical.valueOff'),
  empty: t('logical.noValue'),
  unknown: t('logical.valueUnknown'),
}));

const groupLabel = (group: ILogicalDeviceGroup): string => group.parentName || t('logical.ungrouped');

const rowSubtitle = (device: ILogicalDeviceView): string => {
  const parts: string[] = [];
  if (device.area) parts.push(device.area);
  if (device.aliases.length) parts.push(device.aliases.join(', '));
  return parts.join(' · ') || device.logicalId;
};

const capabilityState = (device: ILogicalDeviceView, capability: ILogicalCapability): ILogicalCapabilityState | undefined =>
  device.state?.[capability.key];

const isCapabilityOn = (device: ILogicalDeviceView, capability: ILogicalCapability): boolean =>
  toLogicalOn(capabilityState(device, capability)?.value);

const capabilityValue = (device: ILogicalDeviceView, capability: ILogicalCapability): string =>
  formatLogicalCapabilityValue(capability, capabilityState(device, capability), valueLabels.value);

const statusLabel = (device: ILogicalDeviceView, capability: ILogicalCapability): string =>
  t(`logical.status.${capabilityState(device, capability)?.status ?? 'unknown'}`);

const statusDotClass = (device: ILogicalDeviceView, capability: ILogicalCapability): string => {
  const tone = logicalStatusTone(capabilityState(device, capability)?.status ?? 'unknown');
  if (tone === 'green') return 'bg-green-main';
  if (tone === 'amber') return 'bg-amber-main';
  if (tone === 'red') return 'bg-red-main';
  return 'bg-gray-main';
};

const quickCapability = (device: ILogicalDeviceView): ILogicalCapability | undefined =>
  device.capabilities.find(capability => capability.type === 'on_off' && capability.access === 'rw');

const quickIsOn = (device: ILogicalDeviceView): boolean => {
  const capability = quickCapability(device);
  return capability ? isCapabilityOn(device, capability) : false;
};

const isQuickBusy = (device: ILogicalDeviceView): boolean => {
  const capability = quickCapability(device);
  if (!capability || !actionBusy) return false;
  return actionBusy.logicalId === device.logicalId && actionBusy.capabilityKey === capability.key;
};

const isExpanded = (device: ILogicalDeviceView): boolean => expandedId === device.logicalId;

const panelId = (device: ILogicalDeviceView): string => `logical-device-${device.logicalId.replace(/[^a-zA-Z0-9_-]/g, '-')}`;

const onSelect = (device: ILogicalDeviceView): void => emit('select', device);

const onToggle = (device: ILogicalDeviceView): void => emit('toggle', device);

const onQuickToggle = (device: ILogicalDeviceView): void => {
  const capability = quickCapability(device);
  if (!capability || actionBusy) return;
  emit('action', device, capability, !isCapabilityOn(device, capability));
};
</script>
