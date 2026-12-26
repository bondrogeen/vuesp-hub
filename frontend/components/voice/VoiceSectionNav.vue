<template>
  <nav class="mb-4 flex flex-wrap items-center gap-2" :aria-label="t('voice.nav.label')">
    <VButton
      v-for="item in ITEMS"
      :key="item.to"
      size="sm"
      :color="isActive(item.to) ? 'blue' : 'gray'"
      :variant="isActive(item.to) ? 'solid' : 'outline'"
      :aria-current="isActive(item.to) ? 'page' : undefined"
      @click="onNavigate(item.to)"
    >
      {{ t(item.labelKey) }}
    </VButton>
  </nav>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { VButton } from 'vuesp-components/components';

interface IVoiceNavItem {
  to: string;
  labelKey: string;
}

const ITEMS: readonly IVoiceNavItem[] = [
  { to: '/voice/', labelKey: 'voice.nav.assistant' },
  { to: '/voice/debug/', labelKey: 'voice.nav.debug' },
  { to: '/voice/asr/', labelKey: 'voice.nav.asr' },
  { to: '/voice/tts/', labelKey: 'voice.nav.tts' },
  { to: '/voice/llm/', labelKey: 'voice.nav.llm' },
  { to: '/voice/models/', labelKey: 'voice.nav.models' },
  { to: '/voice/devices/', labelKey: 'voice.nav.devices' },
  { to: '/voice/settings/', labelKey: 'voice.nav.settings' },
];

const { t } = useI18n();
const route = useRoute();
const router = useRouter();

const normalize = (path: string): string => {
  const clean = (path.split(/[?#]/)[0] || '/').replace(/\/+$/, '');
  return clean || '/';
};

const isActive = (path: string): boolean => normalize(route.path) === normalize(path);

const onNavigate = (path: string): void => {
  if (!isActive(path)) void router.push(path);
};
</script>
