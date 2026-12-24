<template>
  <div>
    <div class="mb-6">
      <h1>{{ t('files.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-25 dark:text-gray-main">{{ t('files.subtitle') }}</p>
    </div>

    <div class="flex flex-col items-center justify-center rounded-lg border border-dashed border-gray-light-10 px-4 py-12 text-center dark:border-white/10">
      <VIcon name="storage" class="size-10 text-gray-main" />
      <p class="mt-4 text-sm font-medium text-gray-dark-40 dark:text-white">{{ t('files.emptyTitle') }}</p>
      <p class="mt-1 text-sm text-gray-dark-25 dark:text-gray-main">{{ t('files.emptyHint') }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { VIcon } from 'vuesp-components/components';

const { t } = useI18n();
</script>
