<template>
  <div class="mt-2 flex w-full flex-col gap-1">
    <div
      class="h-2 w-full overflow-hidden rounded-full bg-gray-light-30/60 dark:bg-white/10"
      role="progressbar"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="percent !== undefined ? clampedPercent : undefined"
    >
      <!-- Dynamic width is a runtime progress value and cannot be expressed with static Tailwind classes. -->
      <div
        class="h-full rounded-full bg-cyan-main transition-all"
        :class="percent === undefined ? 'w-1/3 animate-pulse' : ''"
        :style="percent !== undefined ? { width: `${clampedPercent}%` } : undefined"
      ></div>
    </div>
    <p v-if="phase" class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ phase }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';

import type { IModelInstallToastProgressProps } from './ModelInstallToastProgress.types.ts';

const props = defineProps<IModelInstallToastProgressProps>();

const clampedPercent = computed(() => {
  const value = props.percent;
  if (value === undefined || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
});
</script>
