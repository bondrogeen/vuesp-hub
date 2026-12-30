<template>
  <div>
    <div class="mb-6">
      <h1>{{ t('profile.title') }}</h1>
    </div>

    <div
      class="mb-4 inline-flex flex-wrap items-center gap-1 rounded-lg border border-gray-light-10/70 bg-white/40 p-1 dark:border-white/10 dark:bg-white/5"
      role="tablist"
      :aria-label="t('profile.tabs.label')"
    >
      <button
        v-for="tab in TABS"
        :id="`profile-${tab.key}-tab`"
        :key="tab.key"
        type="button"
        role="tab"
        :aria-selected="activeTab === tab.key"
        :aria-controls="`profile-${tab.key}-panel`"
        :class="tabClass(activeTab === tab.key)"
        @click="activeTab = tab.key"
      >
        {{ t(tab.labelKey) }}
      </button>
    </div>

    <div
      v-show="activeTab === 'main'"
      id="profile-main-panel"
      role="tabpanel"
      aria-labelledby="profile-main-tab"
      class="grid grid-cols-1 gap-4 xl:grid-cols-2"
    >
      <VCard :title="t('profile.account')" hover class="self-start">
        <div class="flex flex-wrap items-center gap-4">
          <div class="flex h-14 w-14 items-center justify-center rounded-full bg-gradient-to-br from-cyan-main to-blue-main text-lg font-semibold uppercase text-white shadow-sm">
            {{ initials }}
          </div>

          <div class="min-w-0">
            <p class="truncate text-base font-semibold text-gray-dark-40 dark:text-white">{{ username }}</p>
            <p class="text-sm text-gray-dark-25 dark:text-gray-main">{{ roleLabel }}</p>
          </div>
        </div>

        <dl class="mt-4 grid grid-cols-1 gap-3 border-t border-gray-light-10/70 pt-4 text-sm sm:grid-cols-3 dark:border-white/10">
          <div>
            <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('profile.role') }}</dt>
            <dd class="mt-1 font-medium text-gray-dark-40 dark:text-white">{{ roleLabel }}</dd>
          </div>
          <div>
            <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('profile.scope') }}</dt>
            <dd class="mt-1 font-medium text-gray-dark-40 dark:text-white">{{ t('profile.thisHub') }}</dd>
          </div>
          <div>
            <dt class="text-xs text-gray-dark-25 dark:text-gray-main">{{ t('profile.authentication') }}</dt>
            <dd class="mt-1 font-medium text-gray-dark-40 dark:text-white">JWT</dd>
          </div>
        </dl>
      </VCard>

      <VCard :title="t('profile.changePassword')" hover class="h-full">
        <div class="mb-4 rounded-md border border-blue-400/40 bg-blue-50/80 px-4 py-3 text-sm text-blue-800 dark:border-blue-500/30 dark:bg-blue-950/30 dark:text-blue-200">
          {{ t('profile.passwordNotConnected') }}
        </div>

        <div class="flex flex-col gap-3">
          <VTextField v-model="currentPassword" :label="t('profile.currentPassword')" type="password" autocomplete="current-password" hide-message />
          <VTextField v-model="newPassword" :label="t('profile.newPassword')" type="password" autocomplete="new-password" hide-message />
          <VTextField v-model="confirmPassword" :label="t('profile.confirmPassword')" type="password" autocomplete="new-password" hide-message />
        </div>

        <div class="mt-4 flex justify-end">
          <VButton color="blue" disabled>{{ t('profile.saveChanges') }}</VButton>
        </div>
      </VCard>
    </div>

    <div
      v-show="activeTab === 'system'"
      id="profile-system-panel"
      role="tabpanel"
      aria-labelledby="profile-system-tab"
      class="grid grid-cols-1 gap-4 xl:grid-cols-2"
    >
      <SystemUpdateCard />
      <SystemBackupCard />
    </div>

    <div
      v-show="activeTab === 'asr'"
      id="profile-asr-panel"
      role="tabpanel"
      aria-labelledby="profile-asr-tab"
    >
      <VoiceAsrPanel />
    </div>

    <div
      v-show="activeTab === 'tts'"
      id="profile-tts-panel"
      role="tabpanel"
      aria-labelledby="profile-tts-tab"
    >
      <VoiceTtsPanel />
    </div>

    <div
      v-show="activeTab === 'llm'"
      id="profile-llm-panel"
      role="tabpanel"
      aria-labelledby="profile-llm-tab"
    >
      <VoiceLlmPanel />
    </div>

    <div
      v-show="activeTab === 'vad'"
      id="profile-vad-panel"
      role="tabpanel"
      aria-labelledby="profile-vad-tab"
    >
      <VoiceSettingsPanel />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VTextField, VCard } from 'vuesp-components/components';

import SystemBackupCard from '@/components/system/SystemBackupCard.vue';
import SystemUpdateCard from '@/components/system/SystemUpdateCard.vue';
import VoiceAsrPanel from '@/components/voice/VoiceAsrPanel.vue';
import VoiceLlmPanel from '@/components/voice/VoiceLlmPanel.vue';
import VoiceSettingsPanel from '@/components/voice/VoiceSettingsPanel.vue';
import VoiceTtsPanel from '@/components/voice/VoiceTtsPanel.vue';
import { getRole, getUsername } from '@/utils/auth.ts';

type TProfileTab = 'main' | 'system' | 'asr' | 'tts' | 'llm' | 'vad';

interface IProfileTabOption {
  key: TProfileTab;
  labelKey: string;
}

const TABS: readonly IProfileTabOption[] = [
  { key: 'main', labelKey: 'profile.tabs.main' },
  { key: 'system', labelKey: 'profile.tabs.system' },
  { key: 'asr', labelKey: 'profile.tabs.asr' },
  { key: 'tts', labelKey: 'profile.tabs.tts' },
  { key: 'llm', labelKey: 'profile.tabs.llm' },
  { key: 'vad', labelKey: 'profile.tabs.vad' },
];

const { t } = useI18n();
const username = computed(() => getUsername() || 'admin');
const roleLabel = computed(() => t(`admin.roles.${getRole()}`));
const initials = computed(() => username.value.slice(0, 2).toUpperCase());

const activeTab = ref<TProfileTab>('main');

const tabClass = (active: boolean): string => (active
  ? 'rounded-md bg-cyan-main px-3 py-1 text-sm font-medium text-white'
  : 'rounded-md px-3 py-1 text-sm font-medium text-gray-dark-30 transition hover:bg-gray-light-30/60 dark:text-gray-light-10 dark:hover:bg-white/10');

const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
</script>
