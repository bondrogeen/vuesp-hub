<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6">
      <h1>{{ t('voice.pages.tts.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.tts.subtitle') }}</p>
    </div>

    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VAlert v-if="actionError" variant="error" :title="actionError" />
      <VAlert v-if="savedMessage" variant="success" :title="savedMessage" />

      <div class="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <VCard variant="glass" padding="lg">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.settings.ttsSection') }}</h2>
          <p class="mt-1 text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.tts.saveHint') }}</p>

          <div class="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <VSelect
              :model-value="providerLabel"
              :items="providerOptions"
              :label="t('voice.settings.provider')"
              hide-message
              @change="onProviderChange"
            />
            <VSelect
              :model-value="voiceLabel"
              :items="voiceOptions"
              :label="t('voice.settings.voice')"
              hide-message
              @change="onVoiceChange"
            />
            <VSelect
              :model-value="modelLabel"
              :items="modelOptions"
              :label="t('voice.settings.model')"
              hide-message
              @change="onModelChange"
            />
            <VTextField
              :model-value="form.tts.sampleRate"
              :label="t('voice.settings.sampleRate')"
              type="number"
              hide-message
              @update:model-value="onSampleRateInput"
            />
            <VSelect
              :model-value="outputLabel"
              :items="outputOptions"
              :label="t('voice.settings.ttsOutput')"
              hide-message
              @change="onOutputChange"
            />
            <VTextField
              v-model="form.tts.url"
              class="sm:col-span-2"
              :label="t('voice.settings.url')"
              hide-message
            />
          </div>

          <VoiceApiKeyField
            v-if="showApiKey"
            class="mt-3"
            :model-value="form.tts.apiKey"
            :label="t('voice.settings.apiKey')"
            :placeholder="hasSavedApiKey ? t('voice.settings.apiKeySaved') : t('voice.settings.apiKeyPlaceholder')"
            :has-api-key="hasSavedApiKey"
            :is-clearing="clearFlags.tts"
            @update:model-value="onApiKeyInput('tts', $event)"
            @request-clear="requestClearApiKey('tts')"
          />

          <div class="mt-4 flex flex-wrap items-center gap-4">
            <VButton color="blue" :loading="isSaving" :disabled="isSaving" @click="onSave">
              {{ isSaving ? t('voice.settings.saving') : t('voice.settings.save') }}
            </VButton>
          </div>
        </VCard>

        <VCard variant="glass" padding="lg">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white" :title="t('voice.pages.tts.checkHint')">
            {{ t('voice.pages.tts.checkTitle') }}
          </h2>

          <div class="mt-4 flex flex-col gap-3">
            <VTextarea
              v-model="ttsText"
              :label="t('voice.pages.tts.textLabel')"
              :placeholder="t('voice.pages.tts.textPlaceholder')"
              :rows="3"
              :maxlength="4000"
              hide-message
            />
            <div class="flex flex-wrap items-center gap-4">
              <VButton
                color="blue"
                :loading="isSpeaking"
                :disabled="isSpeaking || !ttsText.trim()"
                @click="speak"
              >
                <VIcon name="speaker" class="mr-1 size-4" />
                {{ isSpeaking ? t('voice.pages.tts.speaking') : t('voice.pages.tts.speak') }}
              </VButton>
            </div>

            <VAlert v-if="ttsError" variant="error" :title="ttsError" />

            <div v-if="audioUrl" class="flex flex-col gap-2">
              <h3 class="text-base font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.tts.resultTitle') }}</h3>
              <audio ref="ttsAudio" controls :src="audioUrl" class="w-full" />
              <div class="flex flex-wrap items-center justify-between gap-2">
                <p v-if="audioInfo" class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ audioInfo }}</p>
                <VButton variant="outline" color="gray" size="sm" @click="downloadAudio">
                  <VIcon name="download" class="mr-1 size-4" />
                  {{ t('voice.pages.tts.download') }}
                </VButton>
              </div>
            </div>
          </div>
        </VCard>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VSelect, VTextarea, VTextField, VIcon } from 'vuesp-components/components';

import VoiceApiKeyField from '@/components/voice/VoiceApiKeyField.vue';
import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { requestVoiceLabTts } from '@/utils/voiceLab.ts';
import {
  voiceProviderLabel,
  voiceProviderOptions,
  parseFiniteNumber,
  isLocalProviderUrl,
  resolveProviderUrl,
  VOICE_TTS_KNOWN_URLS,
  VOICE_TTS_PROVIDER_DEFAULTS,
} from '@/utils/voiceSettings.ts';
import type { IVoiceLabTtsMeta, IVoiceSelectOption } from '@/types/voice.ts';
import type { TVoiceTtsOutput, TVoiceTtsProvider } from '@root/shared/voiceSettings.ts';

type TVoiceGender = 'male' | 'female';

interface ITtsVoiceOption {
  voice: string;
  gender?: TVoiceGender;
}

const TTS_PROVIDERS: readonly TVoiceTtsProvider[] = ['sherpa', 'openai', 'gigaedge'];
const TTS_OUTPUTS: readonly TVoiceTtsOutput[] = ['hub', 'client', 'none'];
const TTS_VOICE_OPTIONS: Record<TVoiceTtsProvider, readonly ITtsVoiceOption[]> = {
  sherpa: [
    { voice: 'dmitri', gender: 'male' },
    { voice: 'irina', gender: 'female' },
    { voice: 'denis', gender: 'male' },
    { voice: 'ruslan', gender: 'male' },
  ],
  openai: [
    { voice: 'alloy' },
    { voice: 'nova' },
    { voice: 'echo' },
    { voice: 'fable' },
    { voice: 'onyx' },
    { voice: 'shimmer' },
  ],
  gigaedge: [
    { voice: 'ru-giga-f01', gender: 'female' },
    { voice: 'ru-giga-m01', gender: 'male' },
  ],
};
const TTS_MODEL_OPTIONS: Record<TVoiceTtsProvider, readonly string[]> = {
  sherpa: ['dmitri', 'irina', 'denis', 'ruslan'].map(voice => `vits-piper-ru_RU-${voice}-medium`),
  openai: ['tts-1', 'tts-1-hd'],
  gigaedge: ['gigaedge-ru'],
};

const { t } = useI18n();
const {
  form,
  isLoading,
  loadError,
  isSaving,
  actionError,
  savedMessage,
  clearFlags,
  savedProviders,
  save,
  onApiKeyInput,
  requestClearApiKey,
} = useVoiceSettingsPage();

const ttsText = ref(t('voice.pages.tts.defaultText'));
const isSpeaking = ref(false);
const ttsError = ref('');
const audioUrl = ref('');
const audioMeta = ref<IVoiceLabTtsMeta | null>(null);
const ttsAudio = useTemplateRef<HTMLAudioElement>('ttsAudio');

const providerOptions = computed<IVoiceSelectOption[]>(() =>
  voiceProviderOptions('tts', TTS_PROVIDERS, t),
);
const outputOptions = computed<IVoiceSelectOption[]>(() =>
  TTS_OUTPUTS.map(value => ({
    name: t(`voice.settings.ttsOutputs.${value}`),
    value,
  })),
);
const outputLabel = computed(() =>
  outputOptions.value.find(item => item.value === form.value.tts.output)?.name ?? form.value.tts.output,
);
const providerLabel = computed(() => voiceProviderLabel('tts', form.value.tts.provider, t));
const voiceOptions = computed<IVoiceSelectOption[]>(() => {
  const items: IVoiceSelectOption[] = TTS_VOICE_OPTIONS[form.value.tts.provider].map(option => ({
    value: option.voice,
    name: option.gender
      ? t('voice.pages.tts.voiceOption', {
          voice: option.voice,
          gender: t(`voice.pages.tts.voiceGenders.${option.gender}`),
        })
      : option.voice,
  }));
  const current = form.value.tts.voice;
  if (current && !items.some(item => item.value === current)) {
    items.push({ value: current, name: current });
  }
  return items;
});
const voiceLabel = computed(() =>
  voiceOptions.value.find(item => item.value === form.value.tts.voice)?.name ?? form.value.tts.voice,
);
const modelOptions = computed<IVoiceSelectOption[]>(() => {
  const items: IVoiceSelectOption[] = TTS_MODEL_OPTIONS[form.value.tts.provider].map(model => ({
    value: model,
    name: model,
  }));
  const current = form.value.tts.model;
  if (current && !items.some(item => item.value === current)) {
    items.push({ value: current, name: current });
  }
  return items;
});
const modelLabel = computed(() =>
  modelOptions.value.find(item => item.value === form.value.tts.model)?.name ?? form.value.tts.model,
);
const showApiKey = computed(() => form.value.tts.provider === 'openai' && !isLocalProviderUrl(form.value.tts.url));
const hasSavedApiKey = computed(() =>
  Boolean(form.value.tts.hasApiKey) && form.value.tts.provider === savedProviders.value.tts,
);

const audioInfo = computed(() => {
  const meta = audioMeta.value;
  if (!meta) return '';
  return t('voice.pages.tts.audioInfo', {
    rate: meta.sampleRate,
    size: (meta.bytes / 1024).toFixed(1),
    duration: meta.durationSec.toFixed(2),
  });
});

const revokeAudio = (): void => {
  if (audioUrl.value) {
    URL.revokeObjectURL(audioUrl.value);
    audioUrl.value = '';
  }
  audioMeta.value = null;
};

const isTtsProvider = (value: string): value is TVoiceTtsProvider =>
  value === 'sherpa' || value === 'openai' || value === 'gigaedge';

const onProviderChange = (item: IVoiceSelectOption): void => {
  if (!isTtsProvider(item.value)) return;
  const provider = item.value;
  const defaults = VOICE_TTS_PROVIDER_DEFAULTS[provider];
  form.value.tts.provider = provider;
  form.value.tts.url = resolveProviderUrl(form.value.tts.url, defaults.url, VOICE_TTS_KNOWN_URLS);
  form.value.tts.model = defaults.model;
  form.value.tts.voice = defaults.voice;
  form.value.tts.sampleRate = defaults.sampleRate;
};

const onModelChange = (item: IVoiceSelectOption): void => {
  const model = item.value;
  form.value.tts.model = model;
  if (form.value.tts.provider === 'sherpa') {
    const match = /^vits-piper-ru_RU-(.+)-medium$/.exec(model);
    if (match?.[1]) form.value.tts.voice = match[1];
  } else if (form.value.tts.provider === 'gigaedge') {
    if (!form.value.tts.voice.trim()) form.value.tts.voice = 'ru-giga-f01';
  }
};

const onVoiceChange = (item: IVoiceSelectOption): void => {
  const voice = item.value;
  form.value.tts.voice = voice;
  if (form.value.tts.provider === 'sherpa') {
    form.value.tts.model = `vits-piper-ru_RU-${voice}-medium`;
  } else if (form.value.tts.provider === 'gigaedge') {
    form.value.tts.model = 'gigaedge-ru';
  }
};

const onSampleRateInput = (value: string): void => {
  const parsed = parseFiniteNumber(value);
  if (parsed !== null) form.value.tts.sampleRate = parsed;
};

const onOutputChange = (item: IVoiceSelectOption): void => {
  if (TTS_OUTPUTS.includes(item.value as TVoiceTtsOutput)) {
    form.value.tts.output = item.value as TVoiceTtsOutput;
  }
};

const onSave = async (): Promise<void> => {
  await save();
};

const speak = async (): Promise<void> => {
  const text = ttsText.value.trim();
  if (!text || isSpeaking.value) return;
  isSpeaking.value = true;
  ttsError.value = '';
  revokeAudio();
  try {
    const apiKey = showApiKey.value ? form.value.tts.apiKey.trim() : '';
    const result = await requestVoiceLabTts({
      text,
      provider: form.value.tts.provider,
      url: form.value.tts.url,
      model: form.value.tts.model,
      voice: form.value.tts.voice,
      sampleRate: form.value.tts.sampleRate,
      ...(apiKey ? { apiKey } : {}),
    });
    const url = URL.createObjectURL(result.blob);
    const sampleRate = result.sampleRate || form.value.tts.sampleRate;
    const pcmBytes = Math.max(0, result.bytes - 44);
    const durationSec = sampleRate > 0 ? pcmBytes / 2 / sampleRate : 0;
    audioUrl.value = url;
    audioMeta.value = { sampleRate, bytes: result.bytes, durationSec };
    await nextTick();
    const player = ttsAudio.value;
    if (player) {
      player.load();
      void player.play().catch(() => undefined);
    }
  } catch (error) {
    ttsError.value = error instanceof Error && error.message
      ? error.message
      : t('voice.pages.tts.errorFallback');
  } finally {
    isSpeaking.value = false;
  }
};

const downloadAudio = (): void => {
  if (!audioUrl.value) return;
  const link = document.createElement('a');
  link.href = audioUrl.value;
  link.download = 'voice-lab.wav';
  document.body.appendChild(link);
  link.click();
  link.remove();
};

onBeforeUnmount(() => {
  revokeAudio();
});
</script>
