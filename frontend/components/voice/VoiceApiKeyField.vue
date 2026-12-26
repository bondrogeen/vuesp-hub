<template>
  <div class="flex flex-col gap-2">
    <VTextField
      :model-value="modelValue"
      type="password"
      autocomplete="off"
      :label="label"
      :placeholder="placeholder"
      hide-message
      @update:model-value="onInput"
    />
    <div v-if="hasApiKey" class="flex flex-wrap items-center gap-2">
      <VButton
        v-if="!isClearing"
        size="sm"
        variant="outline"
        color="red"
        @click="onClear"
      >
        {{ t('voice.settings.clearApiKey') }}
      </VButton>
      <p v-else class="text-xs text-amber-600 dark:text-amber-300">{{ t('voice.settings.apiKeyWillClear') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { VButton, VTextField } from 'vuesp-components/components';

import type { IVoiceApiKeyFieldEmits, IVoiceApiKeyFieldProps } from './VoiceApiKeyField.types.ts';

defineProps<IVoiceApiKeyFieldProps>();
const emit = defineEmits<IVoiceApiKeyFieldEmits>();
const { t } = useI18n();

const onInput = (value: string): void => emit('update:modelValue', value);
const onClear = (): void => emit('request-clear');
</script>
