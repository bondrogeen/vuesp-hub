<template>
  <div>
    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VCard variant="glass" padding="lg">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">
            {{ t('voice.pages.settings.vadSection') }}
          </h2>
          <div class="flex items-center gap-2">
            <VButton
              type="icon"
              color="blue"
              :loading="isSaving"
              :disabled="isSaving || isTesting"
              :title="isSaving ? t('voice.settings.saving') : t('voice.settings.save')"
              :aria-label="isSaving ? t('voice.settings.saving') : t('voice.settings.save')"
              @click="onSave"
            >
              <VIcon v-if="!isSaving" name="save" class="size-4" />
            </VButton>
          </div>
        </div>

        <div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <VTextField
            :model-value="form.vad.silenceMs"
            :label="t('voice.pages.settings.silenceMs')"
            type="number"
            hide-message
            @update:model-value="onVadInput('silenceMs', $event)"
          />
          <VTextField
            :model-value="form.vad.maxUtteranceMs"
            :label="t('voice.pages.settings.maxUtteranceMs')"
            type="number"
            hide-message
            @update:model-value="onVadInput('maxUtteranceMs', $event)"
          />
          <VTextField
            :model-value="form.vad.threshold"
            :label="t('voice.pages.settings.threshold')"
            type="number"
            hide-message
            @update:model-value="onVadInput('threshold', $event)"
          />
          <VTextField
            :model-value="form.historyTurns"
            :label="t('voice.pages.settings.historyTurns')"
            type="number"
            hide-message
            @update:model-value="onHistoryTurnsInput"
          />
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.settings.testTitle') }}</h2>

        <div class="mt-4 flex flex-col gap-4">
          <div class="flex flex-wrap items-center gap-3">
            <VButton color="blue" :loading="isTesting" :disabled="isSaving || isTesting" @click="testProviders">
              {{ isTesting ? t('voice.pages.settings.testingProviders') : t('voice.pages.settings.testProviders') }}
            </VButton>
          </div>

          <VAlert v-if="testError" variant="error" :title="testError" />

          <div v-if="healthItems.length" class="flex flex-col gap-4">
            <VCard v-for="item in healthItems" :key="item.key" variant="outline" padding="lg">
              <div class="flex flex-wrap items-center justify-between gap-3">
                <span class="text-sm font-medium text-gray-dark-40 dark:text-white">{{ item.label }}</span>
                <span
                  class="text-sm"
                  :class="item.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-red-600 dark:text-red-300'"
                >
                  {{ item.ok ? t('voice.settings.testOk') : t('voice.settings.testFailed') }}
                </span>
              </div>
              <p v-if="item.message" class="mt-2 break-words text-xs text-gray-dark-30 dark:text-gray-light-10">
                {{ item.message }}
              </p>
            </VCard>
          </div>
          <VCard v-else variant="outline" padding="lg" class="min-h-32">
            <div class="flex min-h-24 items-center justify-center">
              <p class="text-sm text-gray-dark-30 dark:text-gray-light-10">
                {{ t('voice.settings.checkResultEmpty') }}
              </p>
            </div>
          </VCard>
        </div>
      </VCard>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VTextField, VIcon } from 'vuesp-components/components';

import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { api } from '@/utils/helpers.ts';
import { parseFiniteNumber } from '@/utils/voiceSettings.ts';
import type { IVoiceHealthResponse, IVoiceHealthResult } from '@/types/voice.ts';
import type { IVoiceVadSettings } from '@root/shared/voiceSettings.ts';

const { t } = useI18n();
const { form, isLoading, loadError, isSaving, save } = useVoiceSettingsPage();

const isTesting = ref(false);
const testError = ref('');
const healthResults = ref<IVoiceHealthResponse['results'] | null>(null);

const healthItems = computed<Array<{ key: 'asr' | 'tts' | 'llm'; label: string; ok: boolean; message?: string }>>(
  () => {
    const results = healthResults.value;
    if (!results) return [];
    return (['asr', 'tts', 'llm'] as const).map((key) => {
      const result: IVoiceHealthResult = results[key];
      return {
        key,
        label: t(`voice.settings.test${key[0]!.toUpperCase()}${key.slice(1)}`),
        ok: result.ok,
        ...(result.message ? { message: result.message } : {}),
      };
    });
  }
);

const onVadInput = (key: keyof IVoiceVadSettings, value: string): void => {
  const parsed = parseFiniteNumber(value);
  if (parsed !== null) form.value.vad[key] = Math.round(parsed);
};

const onHistoryTurnsInput = (value: string): void => {
  const parsed = parseFiniteNumber(value);
  if (parsed !== null) form.value.historyTurns = Math.round(parsed);
};

const onSave = async (): Promise<void> => {
  await save();
};

const testProviders = async (): Promise<void> => {
  if (isTesting.value) return;
  isTesting.value = true;
  testError.value = '';
  try {
    const response = await api.post<IVoiceHealthResponse>('/voice/settings/test', { body: '{}' });
    healthResults.value = response.results;
  } catch (error) {
    testError.value = error instanceof Error && error.message ? error.message : t('voice.settings.testFailed');
  } finally {
    isTesting.value = false;
  }
};
</script>
