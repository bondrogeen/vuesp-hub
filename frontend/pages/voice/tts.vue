<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6">
      <h1>{{ t('voice.pages.tts.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.tts.subtitle') }}</p>
    </div>

    <VoiceTtsPanel />
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import VoiceTtsPanel from '@/components/voice/VoiceTtsPanel.vue';

const { t } = useI18n();
</script>
