<template>
  <div class="flex flex-col gap-1" :class="compact ? 'min-w-0' : 'min-w-32'">
    <div v-if="entity.type === 'dimmer'" class="flex items-center gap-2">
      <input
        type="range"
        :min="minValue"
        :max="maxValue"
        :step="stepValue"
        :value="rangeValue"
        :disabled="isPending"
        class="w-28 accent-cyan-main disabled:opacity-50"
        :aria-label="entity.name"
        @input="onRangeInput"
        @change="onRangeChange"
      />
      <span class="w-14 shrink-0 text-xs text-gray-dark-25 dark:text-gray-main">{{ rangeLabel }}</span>
    </div>

    <VButton
      v-else-if="entity.type === 'button'"
      color="blue"
      size="sm"
      class="w-fit"
      :loading="isPending"
      :disabled="isPending"
      @click="onButtonClick"
    >
      {{ t('objects.toggle') }}
    </VButton>

    <div v-else-if="entity.type === 'input'" class="flex items-center gap-2">
      <input
        type="text"
        :value="inputValue"
        :disabled="isPending"
        class="h-8 min-w-0 rounded-md border border-gray-light-10 bg-white/70 px-2 text-sm text-gray-dark-40 outline-none transition focus:border-cyan-main disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-white"
        :class="compact ? 'w-32' : 'w-40'"
        :aria-label="entity.name"
        @input="onTextInput"
        @focus="isFocused = true"
        @blur="isFocused = false"
        @keydown.enter.prevent="onInputSend"
      />
      <VButton
        color="blue"
        size="sm"
        class="shrink-0"
        :loading="isPending"
        :disabled="isPending"
        @click="onInputSend"
      >
        {{ t('objects.send') }}
      </VButton>
    </div>

    <select
      v-else-if="entity.type === 'list'"
      :value="listValue"
      :disabled="isPending"
      class="h-8 min-w-0 rounded-md border border-gray-light-10 bg-white/70 px-2 text-sm text-gray-dark-40 outline-none transition focus:border-cyan-main disabled:opacity-50 dark:border-white/10 dark:bg-white/5 dark:text-white"
      :class="compact ? 'w-40' : 'w-48'"
      :aria-label="entity.name"
      @change="onListChange"
    >
      <option v-if="!listItems.length" value="">—</option>
      <option v-for="item in listItems" :key="String(item.value)" :value="String(item.value)">{{ item.name }}</option>
    </select>

    <div class="min-h-5 text-xs leading-5" :aria-live="statusText ? 'polite' : undefined">
      <span v-if="isPending" class="text-gray-main">{{ t('objects.sending') }}</span>
      <span v-else-if="errorMessage" class="break-words text-red-600 dark:text-red-400">{{ errorMessage }}</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton } from 'vuesp-components/components';

import { api } from '@/utils/helpers.ts';
import type { IActionResult } from '@/types';
import type { IObjectControlProps } from './ObjectControl.types.ts';

const props = defineProps<IObjectControlProps>();
const { t } = useI18n();

const draft = ref<string | null>(null);
const isFocused = ref(false);
const isDragging = ref(false);
const isDirty = ref(false);
const localPending = ref(false);
const localError = ref('');

const isPending = computed(() => localPending.value || Boolean(props.entity.set?.pending));
const errorMessage = computed(() => localError.value || props.entity.set?.error?.message || '');

const entityNumber = computed(() => {
  const value = props.entity.get?.value;
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
});

const minValue = computed(() => props.entity.set?.constraints?.min ?? 0);
const maxValue = computed(() => props.entity.set?.constraints?.max ?? 100);
const stepValue = computed(() => props.entity.set?.constraints?.step ?? 1);

const rangeValue = computed(() => (draft.value !== null ? Number(draft.value) : entityNumber.value ?? minValue.value));
const rangeLabel = computed(() => `${draft.value ?? String(entityNumber.value ?? minValue.value)}${props.entity.set?.constraints?.unit ?? ''}`);

const inputValue = computed(() => {
  if (draft.value !== null) return draft.value;
  const value = props.entity.get?.value;
  return typeof value === 'string' ? value : '';
});

const listItems = computed(() => props.entity.set?.constraints?.items ?? []);
const listValue = computed(() => {
  const value = props.entity.get?.value;
  if (value === undefined || value === null) return '';
  const text = String(value);
  const match = listItems.value.find(item => String(item.value) === text);
  return match ? String(match.value) : text;
});

const statusText = computed(() => (isPending.value ? t('objects.sending') : errorMessage.value));

const toggleValue = computed<boolean | number>(() => {
  const value = props.entity.get?.value;
  if (typeof value === 'boolean') return !value;
  if (typeof value === 'number') return value === 0 ? 1 : 0;
  return !value;
});

// Only follow the entity when the user is neither editing nor waiting for a command.
// This prevents snapshots/patches from overwriting an in-progress draft.
watch(
  () => props.entity.get?.value,
  () => {
    if (isPending.value) return;

    if (props.entity.type === 'dimmer') {
      if (isDragging.value) return;
      draft.value = null;
      return;
    }

    if (props.entity.type === 'input') {
      if (isFocused.value || isDirty.value) return;
      draft.value = null;
    }
  },
);

const sendCommand = async (value: unknown): Promise<boolean> => {
  if (localPending.value) return false;
  localPending.value = true;
  localError.value = '';
  try {
    if (props.submit) {
      await props.submit(value);
      return true;
    }
    const response = await api.post<IActionResult>('/actions', {
      body: JSON.stringify({ deviceId: props.deviceId, entityKey: props.entity.key, value }),
    });
    if (response?.status === 'failed' || response?.status === 'timeout') {
      const message = typeof response.error === 'string' ? response.error : response.error?.message;
      throw new Error(message || t('objects.sendError'));
    }
    return true;
  } catch (error) {
    localError.value = error instanceof Error ? error.message : t('objects.sendError');
    return false;
  } finally {
    localPending.value = false;
  }
};

const onRangeInput = (event: Event): void => {
  isDragging.value = true;
  draft.value = (event.target as HTMLInputElement).value;
};

const onRangeChange = (event: Event): void => {
  const raw = (event.target as HTMLInputElement).value;
  draft.value = raw;
  isDragging.value = false;
  const value = Number(raw);
  if (Number.isFinite(value)) void sendCommand(value);
};

const onTextInput = (event: Event): void => {
  draft.value = (event.target as HTMLInputElement).value;
  isDirty.value = true;
};

const onInputSend = async (): Promise<void> => {
  if (isPending.value) return;
  const sent = await sendCommand(inputValue.value);
  if (sent) isDirty.value = false;
};

const onButtonClick = (): void => {
  if (isPending.value) return;
  void sendCommand(toggleValue.value);
};

const onListChange = (event: Event): void => {
  if (isPending.value) return;
  const selected = (event.target as HTMLSelectElement).value;
  const item = listItems.value.find(entry => String(entry.value) === selected);
  void sendCommand(item ? item.value : selected);
};
</script>
