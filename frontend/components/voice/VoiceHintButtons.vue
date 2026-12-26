<template>
  <div v-if="items.length" class="flex flex-wrap items-center gap-2">
    <span class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ label }}:</span>
    <VButton
      v-for="item in items"
      :key="item"
      size="sm"
      variant="outline"
      color="gray"
      @click="emit('select', item)"
    >
      {{ item }}
    </VButton>
  </div>
</template>

<script setup lang="ts">
import { VButton } from 'vuesp-components/components';

import type { IVoiceHintButtonsEmits, IVoiceHintButtonsProps } from './VoiceHintButtons.types.ts';

defineProps<IVoiceHintButtonsProps>();
const emit = defineEmits<IVoiceHintButtonsEmits>();
</script>
