<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6">
      <h1>{{ t('voice.pages.llm.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.llm.subtitle') }}</p>
    </div>

    <VoiceLlmPanel />
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import VoiceLlmPanel from '@/components/voice/VoiceLlmPanel.vue';

const { t } = useI18n();
</script>
