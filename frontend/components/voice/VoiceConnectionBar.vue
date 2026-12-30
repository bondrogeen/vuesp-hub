<template>
  <div class="flex flex-col gap-2">
    <div class="flex flex-wrap items-center gap-2">
      <VButton
        color="blue"
        :disabled="isDisabled"
        :loading="isChecking"
        :title="checkLabel"
        :aria-label="checkLabel"
        @click="onCheck"
      >
        <VIcon v-if="!isChecking" name="refresh" class="size-4" />
        {{ checkLabel }}
      </VButton>
    </div>
    <p v-if="statusText" :class="statusClass" :role="statusRole">
      {{ statusText }}
    </p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VIcon } from 'vuesp-components/components';

import { resolveVoiceConnectionStatus, type TVoiceConnectionStatusKind } from '@/utils/voiceSettings.ts';
import type { IVoiceConnectionBarEmits, IVoiceConnectionBarProps } from './VoiceConnectionBar.types.ts';

const props = defineProps<IVoiceConnectionBarProps>();
const emit = defineEmits<IVoiceConnectionBarEmits>();
const { t } = useI18n();

const STATUS_CLASSES: Record<TVoiceConnectionStatusKind, string> = {
  idle: 'text-xs text-gray-dark-30 dark:text-gray-light-10',
  configure: 'text-xs text-gray-dark-30 dark:text-gray-light-10',
  checking: 'text-xs text-gray-dark-30 dark:text-gray-light-10',
  ok: 'text-xs text-green-600 dark:text-green-400',
  error: 'text-xs text-red-600 dark:text-red-400',
};

const checkLabel = computed(() => t(`voice.pages.${props.section}.checkConnection`));
const statusKind = computed(() => resolveVoiceConnectionStatus(props.isReady, props.state));
const isChecking = computed(() => props.state === 'loading');
const isDisabled = computed(() => !props.isReady || isChecking.value);
const statusRole = computed<'alert' | 'status'>(() => (statusKind.value === 'error' ? 'alert' : 'status'));
const statusClass = computed(() => STATUS_CLASSES[statusKind.value]);
const statusText = computed(() => {
  const prefix = `voice.pages.${props.section}`;
  switch (statusKind.value) {
    case 'configure':
      return '';
    case 'checking':
      return t(`${prefix}.connectionChecking`);
    case 'ok':
      return t(`${prefix}.connectionOk`, { count: props.modelsCount });
    case 'error':
      return t(`${prefix}.modelsLoadFailed`);
    default:
      return '';
  }
});

const onCheck = (): void => emit('check');
</script>
