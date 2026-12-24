<template>
  <div>
    <VCard variant="glass" padding="none" class="mx-auto flex max-w-xl flex-col items-center px-6 py-16 text-center">
      <span class="text-5xl font-bold text-cyan-main">403</span>
      <h1 class="mt-4">{{ t('access.forbiddenTitle') }}</h1>
      <p class="mt-2 max-w-sm text-sm text-gray-dark-25 dark:text-gray-main">{{ t('access.forbiddenText') }}</p>
      <VButton color="blue" class="mt-6" to="/">{{ t('access.backHome') }}</VButton>
    </VCard>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { VButton, VCard } from 'vuesp-components/components';

const { t } = useI18n();
</script>
