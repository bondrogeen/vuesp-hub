<template>
  <div>
    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VCard variant="glass" padding="lg">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.settings.asrSection') }}</h2>
          <div class="flex items-center gap-2">
            <VButton v-if="form.asr.provider !== 'openai'" type="icon" color="blue" :title="t('voice.pages.models.addModel')" :aria-label="t('voice.pages.models.addModel')" @click="onAddModel">
              <VIcon name="add" class="size-4" />
            </VButton>
            <VButton type="icon" color="blue" :loading="isSaving" :disabled="isSaving || !canSave" :title="saveButtonTitle" :aria-label="saveButtonTitle" @click="onSave">
              <VIcon v-if="!isSaving" name="save" class="size-4" />
            </VButton>
          </div>
        </div>

        <div class="mt-4 flex flex-col gap-4">
          <div class="grid grid-cols-3 gap-4">
            <VSelect :model-value="providerLabel" :items="providerOptions" :label="t('voice.settings.provider')" hide-message @change="onProviderChange" />
          </div>

          <div v-if="form.asr.provider !== 'openai'" class="grid grid-cols-3 gap-4 items-start gap-3 md:flex-row md:gap-3.5">
            <VSelect
              class="w-full"
              :model-value="asrModelSelectLabel"
              :items="asrModelSelectOptions"
              :label="t('voice.settings.model')"
              :disabled="isAsrModelPickerDisabled"
              hide-message
              @change="onAsrModelSelect"
            />

            <VSelect
              class="w-full min-w-0 md:w-75"
              :model-value="languageOptions.length ? languageLabel : ''"
              :items="languageOptions"
              :label="t('voice.settings.language')"
              :disabled="languageDisabled"
              hide-message
              @change="onLanguageChange"
            />
          </div>
          <template v-else>
            <div v-if="showProviderUrl || showApiKey" class="flex flex-col gap-3 md:flex-row md:items-start md:gap-3.5">
              <VTextField v-if="showProviderUrl" v-model="form.asr.url" class="min-w-0 md:flex-1" :label="t('voice.settings.url')" hide-message />
              <VTextField
                v-if="showApiKey"
                class="min-w-0 md:flex-1"
                :model-value="form.asr.apiKey"
                type="password"
                autocomplete="off"
                :label="t('voice.settings.apiKey')"
                :placeholder="clearFlags.asr ? t('voice.settings.apiKeyWillClear') : hasSavedApiKey ? t('voice.settings.apiKeySaved') : t('voice.settings.apiKeyPlaceholder')"
                hide-message
                @update:model-value="onApiKeyInput('asr', $event)"
              />
              <VSelect
                class="w-full min-w-0 md:w-[200px]"
                :model-value="asrModelSelectLabel"
                :items="asrModelSelectOptions"
                :label="t('voice.settings.model')"
                :disabled="isAsrModelPickerDisabled"
                hide-message
                @change="onAsrModelSelect"
              />
            </div>
            <VSelect
              class="w-full min-w-0 md:w-[200px]"
              :model-value="languageOptions.length ? languageLabel : ''"
              :items="languageOptions"
              :label="t('voice.settings.language')"
              :disabled="languageDisabled"
              hide-message
              @change="onLanguageChange"
            />
          </template>
          <VoiceConnectionBar
            v-if="form.asr.provider === 'openai'"
            section="asr"
            :is-ready="isAsrConnectionReady"
            :state="connectionState"
            :models-count="serverModels.length"
            @check="onCheckConnection"
          />
          <p v-if="asrModelHint" class="text-xs text-amber-600 dark:text-amber-300" role="status">
            {{ asrModelHint }}
          </p>
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">
          {{ t('voice.pages.asr.dictionaryTitle') }}
        </h2>

        <div class="mt-4 flex flex-col gap-4">
          <div class="flex flex-col gap-2">
            <div ref="wordInputWrap" @keydown.enter.prevent="addWord">
              <VTextField v-model="newWord" :label="t('voice.pages.asr.wordAddLabel')" :placeholder="t('voice.pages.asr.wordAddPlaceholder')" hide-message />
            </div>
            <div v-if="dictionaryWords.length" class="flex items-start gap-2">
              <div ref="wordsRowRef" class="min-w-0 flex-1" :class="wordsExpanded ? 'flex flex-wrap gap-2' : 'flex flex-nowrap gap-2 overflow-hidden'">
                <span
                  v-for="word in dictionaryWords"
                  :key="word"
                  class="inline-flex shrink-0 items-center gap-1 rounded-full border border-gray-light-10/70 bg-white/40 py-1 pl-3 pr-1 text-xs font-medium text-gray-dark-40 dark:border-white/10 dark:bg-white/5 dark:text-white"
                >
                  <span class="max-w-48 truncate">{{ word }}</span>
                  <button
                    type="button"
                    class="grid size-5 shrink-0 place-items-center rounded-full text-gray-dark-30 transition hover:bg-gray-light-30 hover:text-gray-dark-40 dark:text-gray-light-10 dark:hover:bg-white/10 dark:hover:text-white"
                    :aria-label="t('voice.pages.asr.removeWord', { word })"
                    :title="t('voice.pages.asr.removeWord', { word })"
                    @click="removeWord(word)"
                  >
                    <VIcon name="close" class="size-3" />
                  </button>
                </span>
              </div>
              <button
                v-if="wordsOverflow || wordsExpanded"
                type="button"
                class="inline-flex shrink-0 items-center gap-1 self-center text-xs font-medium text-cyan-main hover:underline"
                :aria-expanded="wordsExpanded"
                @click="toggleWordsExpanded"
              >
                {{ wordsExpanded ? t('voice.pages.asr.wordsCollapse') : t('voice.pages.asr.wordsShowAll') }}
                <VIcon name="chevron-down" class="size-3 transition-transform" :class="wordsExpanded ? 'rotate-180' : ''" />
              </button>
            </div>
            <p v-else class="text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{ t('voice.pages.asr.customWordsEmpty') }}
            </p>
          </div>
          <VTextarea v-model="form.asr.replacements" :label="t('voice.pages.asr.replacementsLabel')" :placeholder="t('voice.pages.asr.replacementsPlaceholder')" :rows="2" hide-message />
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.asr.checkTitle') }}</h2>

        <div class="mt-4 flex flex-col gap-4">
          <VCard variant="outline" padding="lg" class="min-h-32">
            <VoiceCodeBlock v-if="recognizedText" :text="recognizedText" :label="t('voice.pages.asr.resultTitle')" />
            <div v-else-if="hasRecognized" class="flex min-h-24 items-center justify-center">
              <VAlert variant="warning" :title="t('voice.pages.asr.emptyResult')" />
            </div>
            <div v-else class="flex min-h-24 items-center justify-center">
              <p class="text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.resultEmpty') }}</p>
            </div>
          </VCard>

          <VAlert v-if="recordError" variant="error" :title="recordError" />
          <VAlert v-if="recognizeError" variant="error" :title="recognizeError" />

          <div class="flex flex-wrap items-center gap-3">
            <VButton
              :color="isRecording ? 'red' : 'blue'"
              :loading="isRecognizing"
              :disabled="isRecognizing"
              class="touch-none select-none"
              :aria-pressed="isRecording"
              :aria-label="buttonLabel"
              :title="buttonLabel"
              @pointerdown.prevent="onPressStart"
              @pointerup="onPressEnd"
              @pointercancel="onPressEnd"
              @pointerleave="onPressEnd"
              @keydown.space.prevent="onKeyDown"
              @keyup.space.prevent="onPressEnd"
              @keydown.enter.prevent="onKeyDown"
              @keyup.enter.prevent="onPressEnd"
              @contextmenu.prevent
            >
              <VIcon :name="isRecording ? 'stop-circle' : 'speaker'" class="size-4" />
              {{ buttonLabel }}
            </VButton>

            <span v-if="isRecording" class="text-xs text-red-600 dark:text-red-300">
              <span class="sr-only" role="status" aria-live="polite">{{ t('voice.pages.asr.recordingLive') }}</span>
              <span aria-hidden="true">
                {{ t('voice.pages.asr.recording', { seconds: recordSeconds.toFixed(1) }) }}
              </span>
            </span>
            <span v-else-if="isRecognizing" class="text-xs text-indigo-600 dark:text-indigo-300" role="status" aria-live="polite">
              {{ t('voice.pages.asr.recognizing') }}
            </span>
            <span v-else-if="recordedBase64" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{
                t('voice.pages.asr.recorded', {
                  seconds: recordedDurationSec.toFixed(1),
                  size: formatKb(recordedBytes),
                })
              }}
            </span>
          </div>
        </div>
      </VCard>
    </div>

    <VoiceModelInstallDialog v-if="isModelInstallOpen" kind="asr" @started="isModelInstallOpen = false" @close="isModelInstallOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VSelect, VTextarea, VTextField, VIcon } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';

import VoiceCodeBlock from '@/components/voice/VoiceCodeBlock.vue';
import VoiceConnectionBar from '@/components/voice/VoiceConnectionBar.vue';
import VoiceModelInstallDialog from '@/components/voice/VoiceModelInstallDialog.vue';
import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { useModelProgressStore } from '@/stores/ModelProgressStore';
import { api } from '@/utils/helpers.ts';
import { findInstalledVoiceModel } from '@/utils/voiceModels.ts';
import { VOICE_INPUT_SAMPLE_RATE, concatFloat32, encodePcm16Base64, resampleTo16k } from '@/utils/voiceAudio.ts';
import {
  VOICE_SAVE_BLOCK_REASON_KEYS,
  checkVoiceSaveAvailability,
  voiceProviderLabel,
  voiceProviderOptions,
  voiceAsrLanguageOptions,
  parseDictionaryWords,
  serializeDictionaryWords,
  voiceAsrLanguageOptionsForModel,
  isLocalProviderUrl,
  resolveProviderUrl,
  VOICE_ASR_KNOWN_URLS,
  VOICE_ASR_PROVIDER_DEFAULTS,
  type TVoiceConnectionState,
} from '@/utils/voiceSettings.ts';
import type { IVoiceLabAsrModelsRequest, IVoiceLabAsrModelsResponse, IVoiceLabAsrResponse, IVoiceSelectOption } from '@/types/voice.ts';
import type { IVoiceModelsOverviewResponse } from '@/types/voiceModels.ts';
import type { TVoiceAsrProvider } from '@root/shared/voiceSettings.ts';
import type { IVoiceModelCatalogEntry, IVoiceModelInstalled } from '@root/shared/voiceModels.ts';

const ASR_PROVIDERS: readonly TVoiceAsrProvider[] = ['sherpa', 'openai'];
const ASR_MODEL_PRIORITY_KEYWORDS = ['whisper', 'transcribe', 'audio', 'asr', 'stt', 'speech'] as const;
const PROCESSOR_BUFFER_SIZE = 2_048;
const MAX_RECORDING_SECONDS = 60;
const MAX_RECORDING_MS = MAX_RECORDING_SECONDS * 1_000;
const MODEL_AUTOLOAD_DEBOUNCE_MS = 500;
const INSTALLED_MODELS_REFRESH_THROTTLE_MS = 1_000;

const { t } = useI18n();
const toast = useToast();
const progressStore = useModelProgressStore();

const { form, savedSettings, isLoading, loadError, isSaving, clearFlags, savedProviders, save, onApiKeyInput } = useVoiceSettingsPage();

const isPressing = ref(false);
const isStartingRecord = ref(false);
const isRecording = ref(false);
const recordSeconds = ref(0);
const recordError = ref('');
const recordedBase64 = ref('');
const recordedDurationSec = ref(0);
const recordedBytes = ref(0);
const isRecognizing = ref(false);
const recognizeError = ref('');
const recognizedText = ref('');
const hasRecognized = ref(false);
const newWord = ref('');
const wordsExpanded = ref(false);
const wordsOverflow = ref(false);
const wordInputWrap = useTemplateRef<HTMLElement>('wordInputWrap');
const wordsRowRef = useTemplateRef<HTMLElement>('wordsRowRef');
const isModelInstallOpen = ref(false);
let wordsResizeObserver: ResizeObserver | null = null;

let releasePending = false;
let inputContext: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let processorNode: ScriptProcessorNode | null = null;
let recordTimer: ReturnType<typeof setInterval> | null = null;
let recordStartedAt = 0;
let recordedChunks: Float32Array[] = [];

const installedModels = ref<IVoiceModelInstalled[]>([]);
const modelCatalogEntries = ref<IVoiceModelCatalogEntry[]>([]);
const hasLoadedInstalledModels = ref(false);
const installedModelsError = ref('');
let installedModelsRequestSeq = 0;
let lastInstalledModelsRefreshAt = 0;

const serverModels = ref<string[]>([]);
const isLoadingModels = ref(false);
const connectionState = ref<TVoiceConnectionState>('idle');
let modelsLoadTimer: ReturnType<typeof setTimeout> | null = null;
let modelsRequestSeq = 0;
let isSettingsReady = false;
let lastAutoLoadKey = '';
let lastApiKeyStateKey = '';

const loadInstalledModels = async (): Promise<void> => {
  const seq = ++installedModelsRequestSeq;
  try {
    const response = await api.get<IVoiceModelsOverviewResponse>('/voice/models/');
    if (seq !== installedModelsRequestSeq) return;
    installedModels.value = Array.isArray(response.installed) ? response.installed : [];
    modelCatalogEntries.value = Array.isArray(response.catalog?.entries) ? response.catalog.entries : [];
    installedModelsError.value = '';
  } catch (error) {
    if (seq !== installedModelsRequestSeq) return;
    installedModelsError.value = error instanceof Error && error.message ? error.message : t('voice.pages.models.loadFailed');
  } finally {
    if (seq === installedModelsRequestSeq) hasLoadedInstalledModels.value = true;
  }
};

const refreshInstalledModels = (): void => {
  const now = Date.now();
  if (now - lastInstalledModelsRefreshAt < INSTALLED_MODELS_REFRESH_THROTTLE_MS) return;
  lastInstalledModelsRefreshAt = now;
  void loadInstalledModels();
};

const onWindowFocus = (): void => {
  if (document.visibilityState !== 'visible') return;
  refreshInstalledModels();
};

const onVisibilityChange = (): void => {
  if (document.visibilityState === 'visible') refreshInstalledModels();
};

const installedAsrModels = computed(() => installedModels.value.filter((item) => item.kind === 'asr'));
const isAsrModelMissing = computed(() => form.value.asr.provider === 'sherpa' && hasLoadedInstalledModels.value && !findInstalledVoiceModel(installedModels.value, 'asr', form.value.asr.model));
const asrModelHint = computed<string>(() => {
  if (form.value.asr.provider === 'sherpa') {
    if (!hasLoadedInstalledModels.value) return '';
    if (installedModelsError.value && !installedModels.value.length) {
      return t('voice.pages.models.loadFailed');
    }
    if (!installedAsrModels.value.length) return t('voice.pages.asr.noInstalledModels');
    if (isAsrModelMissing.value) return t('voice.pages.asr.modelNotInstalled');
    return '';
  }
  if (form.value.asr.provider !== 'openai') return '';
  if (connectionState.value !== 'ok') return '';
  if (serverModels.value.length === 0) return t('voice.pages.asr.noServerModels');
  if (!form.value.asr.model.trim()) return t('voice.pages.asr.chooseModelFromServer');
  return '';
});
const asrPickerModelValue = computed(() => (isAsrModelMissing.value ? '' : form.value.asr.model));

const providerOptions = computed<IVoiceSelectOption[]>(() => voiceProviderOptions('asr', ASR_PROVIDERS, t));
const providerLabel = computed(() => voiceProviderLabel('asr', form.value.asr.provider, t));
const asrModelSelectOptions = computed<IVoiceSelectOption[]>(() => {
  if (form.value.asr.provider === 'openai') {
    return serverModels.value.map((model) => ({ name: model, value: model }));
  }
  const sorted = [...installedAsrModels.value].sort((left, right) => Number(Boolean(right.base)) - Number(Boolean(left.base)));
  return sorted.map((model) => ({
    name: model.name || model.modelId,
    value: model.modelId || model.id,
  }));
});
const asrModelSelectLabel = computed<string>(() => {
  const current = asrPickerModelValue.value;
  const match = asrModelSelectOptions.value.find((item) => item.value === current);
  return match?.name ?? current;
});
const currentLocalModelEntry = computed<IVoiceModelCatalogEntry | null>(() => {
  if (form.value.asr.provider !== 'sherpa') return null;
  const model = form.value.asr.model.trim();
  if (!model) return null;
  return modelCatalogEntries.value.find((entry) => (Boolean(entry.modelId) && entry.modelId === model) || entry.id === model) ?? null;
});
const currentLocalModelLanguages = computed<string[]>(() => {
  const entry = currentLocalModelEntry.value;
  if (!entry) return [];
  const languages: string[] = [];
  for (const language of entry.languages ?? []) {
    const normalized = language.trim().toLowerCase();
    if (!normalized || languages.includes(normalized)) continue;
    languages.push(normalized);
  }
  return languages;
});
const localModelAllowsAuto = computed<boolean>(() => {
  const entry = currentLocalModelEntry.value;
  if (!entry) return false;
  if (entry.engine === 'whisper') return true;
  return (entry.modelId ?? '').toLowerCase().includes('parakeet');
});
const localModelDefaultLanguage = computed<string>(() => {
  const languages = currentLocalModelLanguages.value;
  if (!languages.length) return form.value.asr.language.trim() || VOICE_ASR_PROVIDER_DEFAULTS.sherpa.language;
  if (languages.length === 1) return languages[0] ?? 'ru';
  if (languages.includes('ru')) return 'ru';
  if (localModelAllowsAuto.value) return 'auto';
  return languages[0] ?? 'ru';
});
const languageValue = computed<string>(() => {
  const raw = form.value.asr.language.trim();
  const current = raw.toLowerCase();
  if (form.value.asr.provider !== 'sherpa') return current || 'auto';
  const entry = currentLocalModelEntry.value;
  const languages = currentLocalModelLanguages.value;
  if (!entry || !languages.length) return current || 'auto';
  if (languages.length === 1) return languages[0] ?? current;
  if (current && (languages.includes(current) || (localModelAllowsAuto.value && current === 'auto'))) {
    return current;
  }
  return localModelDefaultLanguage.value;
});
const isAsrModelPickerDisabled = computed<boolean>(() => form.value.asr.provider === 'openai' && (!isAsrConnectionReady.value || isLoadingModels.value));
const languageOptions = computed<IVoiceSelectOption[]>(() => {
  const provider = form.value.asr.provider;
  if (provider === 'sherpa') {
    const entry = currentLocalModelEntry.value;
    const languages = currentLocalModelLanguages.value;
    if (!hasLoadedInstalledModels.value || isAsrModelMissing.value || !entry || !languages.length) {
      return [];
    }
    return voiceAsrLanguageOptionsForModel(languages, t, languageValue.value, {
      allowAuto: localModelAllowsAuto.value,
    });
  }
  if (provider !== 'openai') return [];
  if (!isAsrConnectionReady.value || isLoadingModels.value || !form.value.asr.model.trim()) {
    return [];
  }
  // OpenAI /models не возвращает список языков — используем фиксированный набор auto/ru/en.
  return voiceAsrLanguageOptions(t, languageValue.value);
});
const languageDisabled = computed<boolean>(() => {
  const provider = form.value.asr.provider;
  if (provider === 'openai') {
    return !isAsrConnectionReady.value || isLoadingModels.value || !form.value.asr.model.trim() || languageOptions.value.length === 0;
  }
  if (provider !== 'sherpa') return true;
  return !hasLoadedInstalledModels.value || isAsrModelMissing.value || languageOptions.value.length === 0;
});
const languageLabel = computed(() => languageOptions.value.find((item) => item.value === languageValue.value)?.name ?? languageValue.value);
const normalizeAsrLanguageForModel = (): void => {
  if (form.value.asr.provider !== 'sherpa') return;
  const entry = currentLocalModelEntry.value;
  const languages = currentLocalModelLanguages.value;
  if (!entry || !languages.length) return;
  const next = languageValue.value;
  if (form.value.asr.language !== next) form.value.asr.language = next;
};
const dictionaryWords = computed(() => parseDictionaryWords(form.value.asr.customWords));
const showProviderUrl = computed(() => form.value.asr.provider === 'openai');
const showApiKey = computed(() => form.value.asr.provider === 'openai' && !isLocalProviderUrl(form.value.asr.url));
const safeUrlOrigin = (url: string): string => {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return '';
  }
};
const hasSavedApiKey = computed(() => {
  if (!form.value.asr.hasApiKey) return false;
  if (clearFlags.value.asr) return false;
  if (form.value.asr.provider !== 'openai' || savedProviders.value.asr !== 'openai') return false;
  const currentOrigin = safeUrlOrigin(form.value.asr.url);
  const savedOrigin = safeUrlOrigin(savedSettings.value?.asr.url ?? '');
  return Boolean(currentOrigin) && currentOrigin === savedOrigin;
});
const isAsrConnectionReady = computed<boolean>(() => {
  const asr = form.value.asr;
  const url = asr.url.trim();
  if (!url) return false;
  if (asr.provider !== 'openai') return true;
  if (isLocalProviderUrl(url)) return true;
  const hasEnteredKey = !clearFlags.value.asr && asr.apiKey.trim().length > 0;
  return hasEnteredKey || hasSavedApiKey.value;
});
const isLocalModelInstalled = computed<boolean>(() => form.value.asr.provider === 'sherpa' && Boolean(findInstalledVoiceModel(installedModels.value, 'asr', form.value.asr.model)));
const saveAvailability = computed(() =>
  checkVoiceSaveAvailability({
    isLocal: form.value.asr.provider !== 'openai',
    model: form.value.asr.model,
    isLocalModelInstalled: isLocalModelInstalled.value,
    isConnectionReady: isAsrConnectionReady.value,
    connectionState: connectionState.value,
    availableModels: serverModels.value,
  })
);
const canSave = computed<boolean>(() => saveAvailability.value.canSave);
const saveBlockedReasonText = computed<string>(() => {
  const reason = saveAvailability.value.reason;
  return reason ? t(VOICE_SAVE_BLOCK_REASON_KEYS[reason]) : '';
});
const saveButtonTitle = computed<string>(() => {
  if (isSaving.value) return t('voice.settings.saving');
  if (!canSave.value) return saveBlockedReasonText.value || t('voice.settings.save');
  return t('voice.settings.save');
});

const asrModelsEndpointKey = (provider: TVoiceAsrProvider, url: string): string => (provider === 'openai' ? `${provider}|${url.trim().replace(/\/+$/, '').toLowerCase()}` : provider);

const asrApiKeyStateKey = (): string => {
  if (form.value.asr.provider !== 'openai' || !showApiKey.value) return '';
  if (clearFlags.value.asr) return 'clear';
  return form.value.asr.apiKey.trim();
};

const asrModelsApiKey = (): string | null | undefined => {
  if (!showApiKey.value) return undefined;
  if (clearFlags.value.asr) return null;
  const trimmed = form.value.asr.apiKey.trim();
  return trimmed ? trimmed : undefined;
};

const resetAsrModelsState = (): void => {
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  modelsRequestSeq += 1;
  serverModels.value = [];
  isLoadingModels.value = false;
  connectionState.value = 'idle';
};

const normalizeAsrServerModels = (raw: unknown): string[] => {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const models: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    models.push(trimmed);
  }
  return models;
};

const filterRelevantAsrModels = (models: readonly string[]): string[] => {
  const relevant = models.filter((model) => ASR_MODEL_PRIORITY_KEYWORDS.some((keyword) => model.toLowerCase().includes(keyword)));
  return relevant.length > 0 ? relevant : [...models];
};

const loadAsrModels = async (): Promise<void> => {
  if (form.value.asr.provider !== 'openai') {
    resetAsrModelsState();
    return;
  }
  if (!isAsrConnectionReady.value) {
    resetAsrModelsState();
    return;
  }
  const url = form.value.asr.url.trim();
  const seq = ++modelsRequestSeq;
  isLoadingModels.value = true;
  connectionState.value = 'loading';
  try {
    const apiKey = asrModelsApiKey();
    const payload: IVoiceLabAsrModelsRequest = {
      provider: 'openai',
      url,
      ...(apiKey !== undefined ? { apiKey } : {}),
    };
    const response = await api.post<IVoiceLabAsrModelsResponse>('/voice/lab/asr/models', {
      body: JSON.stringify(payload),
    });
    if (seq !== modelsRequestSeq) return;
    const models = filterRelevantAsrModels(normalizeAsrServerModels(response.models));
    serverModels.value = models;
    connectionState.value = 'ok';
    const current = form.value.asr.model.trim();
    if (current && !models.includes(current)) {
      form.value.asr.model = '';
    }
    if (!form.value.asr.model.trim() && models.length === 1) {
      form.value.asr.model = models[0] ?? '';
    }
  } catch {
    if (seq !== modelsRequestSeq) return;
    serverModels.value = [];
    connectionState.value = 'error';
  } finally {
    if (seq === modelsRequestSeq) isLoadingModels.value = false;
  }
};

const scheduleAsrModelsLoad = (delay = MODEL_AUTOLOAD_DEBOUNCE_MS): void => {
  if (!isAsrConnectionReady.value) {
    resetAsrModelsState();
    return;
  }
  if (modelsLoadTimer !== null) clearTimeout(modelsLoadTimer);
  modelsRequestSeq += 1;
  isLoadingModels.value = true;
  connectionState.value = 'loading';
  modelsLoadTimer = setTimeout(() => {
    modelsLoadTimer = null;
    if (!isAsrConnectionReady.value) {
      resetAsrModelsState();
      return;
    }
    void loadAsrModels();
  }, delay);
};

const onCheckConnection = (): void => {
  if (form.value.asr.provider !== 'openai') return;
  if (!isAsrConnectionReady.value || isLoadingModels.value) return;
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  void loadAsrModels();
};

const buttonLabel = computed(() => {
  if (isRecognizing.value) return t('voice.pages.asr.recognizing');
  if (isRecording.value) return t('voice.pages.asr.releaseToRecognize');
  return t('voice.pages.asr.holdToTalk');
});

const formatKb = (bytes: number): string => (bytes / 1024).toFixed(1);

const onProviderChange = (item: IVoiceSelectOption): void => {
  if (item.value !== 'sherpa' && item.value !== 'openai') return;
  const provider = item.value;
  const defaults = VOICE_ASR_PROVIDER_DEFAULTS[provider];
  const previousProvider = form.value.asr.provider;
  const currentModelId = form.value.asr.model;
  form.value.asr.provider = provider;
  form.value.asr.url = resolveProviderUrl(form.value.asr.url, defaults.url, VOICE_ASR_KNOWN_URLS);
  if (provider === 'sherpa') {
    const preferred =
      installedAsrModels.value.find((model) => (model.modelId || model.id) === currentModelId) ??
      installedAsrModels.value.find((model) => (model.modelId || model.id) === defaults.model) ??
      installedAsrModels.value[0];
    form.value.asr.model = preferred ? preferred.modelId || preferred.id : '';
    normalizeAsrLanguageForModel();
    return;
  }
  form.value.asr.language = defaults.language;
  form.value.asr.model = previousProvider === 'openai' ? currentModelId : '';
  resetAsrModelsState();
};

const onAsrModelSelect = (item: IVoiceSelectOption): void => {
  form.value.asr.model = item.value;
  if (form.value.asr.provider === 'openai') return;
  if (!form.value.asr.language.trim()) {
    form.value.asr.language = VOICE_ASR_PROVIDER_DEFAULTS.sherpa.language;
  }
  normalizeAsrLanguageForModel();
};

const onLanguageChange = (item: IVoiceSelectOption): void => {
  form.value.asr.language = item.value;
};

const updateWordsOverflow = (): void => {
  const row = wordsRowRef.value;
  if (!row || !dictionaryWords.value.length) {
    wordsOverflow.value = false;
    wordsExpanded.value = false;
    return;
  }
  if (typeof window === 'undefined') return;
  const children = [...row.children] as HTMLElement[];
  if (!children.length) {
    wordsOverflow.value = false;
    return;
  }
  const style = window.getComputedStyle(row);
  const gap = Number.parseFloat(style.columnGap || style.gap || '0') || 0;
  const total = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0) + gap * Math.max(0, children.length - 1);
  const available = row.clientWidth;
  const overflows = available > 0 ? total > available + 1 : dictionaryWords.value.length > 3;
  if (wordsExpanded.value) {
    wordsOverflow.value = overflows;
    if (!overflows) wordsExpanded.value = false;
    return;
  }
  wordsOverflow.value = overflows;
};

const observeWordsRow = (element: HTMLElement | null): void => {
  if (typeof ResizeObserver === 'undefined') {
    updateWordsOverflow();
    return;
  }
  if (!wordsResizeObserver) {
    wordsResizeObserver = new ResizeObserver(() => updateWordsOverflow());
  }
  wordsResizeObserver.disconnect();
  if (element) wordsResizeObserver.observe(element);
  updateWordsOverflow();
};

const addWord = (): void => {
  const raw = newWord.value.trim();
  if (!raw) return;
  const existing = dictionaryWords.value;
  const seen = new Set(existing.map((word) => word.toLowerCase()));
  const merged = [...existing];
  for (const candidate of parseDictionaryWords(raw)) {
    const key = candidate.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(candidate);
  }
  form.value.asr.customWords = serializeDictionaryWords(merged);
  newWord.value = '';
  void nextTick(() => {
    wordInputWrap.value?.querySelector<HTMLInputElement>('input')?.focus();
    updateWordsOverflow();
  });
};

const removeWord = (word: string): void => {
  const key = word.toLowerCase();
  const remaining = dictionaryWords.value.filter((item) => item.toLowerCase() !== key);
  form.value.asr.customWords = serializeDictionaryWords(remaining);
  void nextTick(updateWordsOverflow);
};

const toggleWordsExpanded = (): void => {
  wordsExpanded.value = !wordsExpanded.value;
  void nextTick(updateWordsOverflow);
};

watch(wordsRowRef, (element) => {
  observeWordsRow(element);
});

watch(dictionaryWords, () => {
  void nextTick(updateWordsOverflow);
});

watch(wordsExpanded, () => {
  void nextTick(updateWordsOverflow);
});

const onAddModel = (): void => {
  isModelInstallOpen.value = true;
};

const onSave = async (): Promise<void> => {
  if (!canSave.value) {
    toast.error(saveBlockedReasonText.value || t('voice.settings.saveBlockedConnectionCheck'));
    return;
  }
  await save();
};

const cleanupInput = (): void => {
  if (recordTimer) {
    clearInterval(recordTimer);
    recordTimer = null;
  }
  const processor = processorNode;
  processorNode = null;
  if (processor) {
    processor.onaudioprocess = null;
    try {
      processor.disconnect();
    } catch {
      // Already disconnected.
    }
  }
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      // Already disconnected.
    }
    sourceNode = null;
  }
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) track.stop();
    mediaStream = null;
  }
  const context = inputContext;
  inputContext = null;
  if (context) {
    void context.close().catch(() => undefined);
  }
};

const startRecording = async (): Promise<void> => {
  if (isRecording.value || isStartingRecord.value || isRecognizing.value) return;
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    isPressing.value = false;
    recordError.value = t('voice.errors.insecureContext');
    return;
  }
  isStartingRecord.value = true;
  recordError.value = '';
  recognizeError.value = '';
  recognizedText.value = '';
  hasRecognized.value = false;
  recordedBase64.value = '';
  recordedDurationSec.value = 0;
  recordedBytes.value = 0;
  recordSeconds.value = 0;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        channelCount: 1,
        sampleRate: VOICE_INPUT_SAMPLE_RATE,
      },
    });
    mediaStream = stream;
    let context: AudioContext;
    try {
      context = new AudioContext({ sampleRate: VOICE_INPUT_SAMPLE_RATE });
    } catch {
      context = new AudioContext();
    }
    inputContext = context;
    if (context.state === 'suspended') await context.resume().catch(() => undefined);
    if (releasePending || !isPressing.value) {
      releasePending = false;
      isPressing.value = false;
      cleanupInput();
      recordError.value = t('voice.pages.asr.recordEmpty');
      return;
    }

    sourceNode = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(PROCESSOR_BUFFER_SIZE, 1, 1);
    processorNode = processor;
    recordedChunks = [];
    const startedAt = Date.now();
    recordStartedAt = startedAt;
    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (!isRecording.value) return;
      const input = event.inputBuffer.getChannelData(0);
      recordedChunks.push(new Float32Array(input));
      if (Date.now() - startedAt >= MAX_RECORDING_MS) void stopRecordingAndRecognize();
    };
    sourceNode.connect(processor);
    processor.connect(context.destination);
    isRecording.value = true;
    recordTimer = setInterval(() => {
      if (!isRecording.value) return;
      recordSeconds.value = (Date.now() - recordStartedAt) / 1000;
    }, 200);
  } catch (error) {
    cleanupInput();
    isPressing.value = false;
    releasePending = false;
    if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
      recordError.value = t('voice.errors.microphoneDenied');
    } else if (error instanceof DOMException && error.name === 'NotFoundError') {
      recordError.value = t('voice.errors.microphoneNotFound');
    } else {
      recordError.value = t('voice.errors.microphone');
    }
  } finally {
    isStartingRecord.value = false;
  }
};

const recognize = async (): Promise<void> => {
  if (!recordedBase64.value || isRecognizing.value || isRecording.value) return;
  if (form.value.asr.provider === 'sherpa') {
    if (!hasLoadedInstalledModels.value) await loadInstalledModels();
    if (!findInstalledVoiceModel(installedModels.value, 'asr', form.value.asr.model)) {
      await loadInstalledModels();
      if (!findInstalledVoiceModel(installedModels.value, 'asr', form.value.asr.model)) {
        toast.error(t('voice.pages.asr.modelNotInstalled'));
        return;
      }
    }
  }
  if (form.value.asr.provider === 'openai' && !form.value.asr.model.trim()) {
    toast.error(t('voice.pages.asr.chooseModelFromServer'));
    return;
  }
  isRecognizing.value = true;
  recognizeError.value = '';
  recognizedText.value = '';
  hasRecognized.value = false;
  try {
    const apiKey = showApiKey.value ? form.value.asr.apiKey.trim() : '';
    const response = await api.post<IVoiceLabAsrResponse>('/voice/lab/asr', {
      body: JSON.stringify({
        pcmBase64: recordedBase64.value,
        sampleRate: VOICE_INPUT_SAMPLE_RATE,
        language: languageValue.value,
        provider: form.value.asr.provider,
        ...(showProviderUrl.value ? { url: form.value.asr.url } : {}),
        model: form.value.asr.model,
        customWords: form.value.asr.customWords,
        replacements: form.value.asr.replacements,
        ...(apiKey ? { apiKey } : {}),
      }),
    });
    recognizedText.value = typeof response.text === 'string' ? response.text : '';
    hasRecognized.value = true;
  } catch (error) {
    recognizeError.value = error instanceof Error && error.message ? error.message : t('voice.pages.asr.errorFallback');
  } finally {
    isRecognizing.value = false;
  }
};

const stopRecordingAndRecognize = async (): Promise<void> => {
  if (!isRecording.value) return;
  const duration = Math.max(0, (Date.now() - recordStartedAt) / 1000);
  const inputRate = inputContext?.sampleRate ?? VOICE_INPUT_SAMPLE_RATE;
  isRecording.value = false;
  isPressing.value = false;
  releasePending = false;
  cleanupInput();
  recordSeconds.value = duration;

  const chunks = recordedChunks;
  recordedChunks = [];
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  if (!total) {
    recordError.value = t('voice.pages.asr.recordEmpty');
    return;
  }
  const merged = concatFloat32(chunks);
  const resampled = resampleTo16k(merged, inputRate);
  if (!resampled.length) {
    recordError.value = t('voice.pages.asr.recordEmpty');
    return;
  }
  recordedBase64.value = encodePcm16Base64(resampled);
  recordedDurationSec.value = duration;
  recordedBytes.value = resampled.length * 2;
  await recognize();
};

const onPressStart = (): void => {
  if (isRecognizing.value || isRecording.value || isPressing.value) return;
  isPressing.value = true;
  releasePending = false;
  void startRecording();
};

const onPressEnd = (): void => {
  if (!isPressing.value && !isRecording.value && !isStartingRecord.value) return;
  isPressing.value = false;
  if (isStartingRecord.value) {
    releasePending = true;
    return;
  }
  if (isRecording.value) void stopRecordingAndRecognize();
};

const onKeyDown = (event: KeyboardEvent): void => {
  if (event.repeat) return;
  onPressStart();
};

watch(
  () => isLoading.value,
  (loading) => {
    if (loading) return;
    if (loadError.value) {
      lastAutoLoadKey = '';
      lastApiKeyStateKey = '';
      isSettingsReady = true;
      return;
    }
    const provider = form.value.asr.provider;
    const url = form.value.asr.url.trim();
    lastAutoLoadKey = asrModelsEndpointKey(provider, url);
    lastApiKeyStateKey = asrApiKeyStateKey();
    isSettingsReady = true;
    if (provider !== 'openai' || !isAsrConnectionReady.value) {
      resetAsrModelsState();
      return;
    }
    void loadAsrModels();
  },
  { immediate: true }
);

watch(
  () => [form.value.asr.provider, form.value.asr.url] as const,
  ([provider, url]) => {
    if (!isSettingsReady || isLoading.value) return;
    const key = asrModelsEndpointKey(provider, url);
    if (key === lastAutoLoadKey) return;
    lastAutoLoadKey = key;
    lastApiKeyStateKey = asrApiKeyStateKey();
    resetAsrModelsState();
    if (provider !== 'openai' || !url.trim()) return;
    if (!isAsrConnectionReady.value) return;
    scheduleAsrModelsLoad();
  }
);

watch(
  () => [form.value.asr.provider, form.value.asr.model, currentLocalModelEntry.value?.id ?? ''] as const,
  () => {
    if (isLoading.value) return;
    normalizeAsrLanguageForModel();
  }
);

watch(
  () => [form.value.asr.apiKey, clearFlags.value.asr, showApiKey.value] as const,
  () => {
    if (!isSettingsReady || isLoading.value) return;
    if (form.value.asr.provider !== 'openai') return;
    const key = asrApiKeyStateKey();
    if (key === lastApiKeyStateKey) return;
    lastApiKeyStateKey = key;
    if (!isAsrConnectionReady.value) {
      resetAsrModelsState();
      return;
    }
    if (!showApiKey.value) return;
    scheduleAsrModelsLoad();
  }
);

onMounted(() => {
  void loadInstalledModels();
  window.addEventListener('focus', onWindowFocus);
  document.addEventListener('visibilitychange', onVisibilityChange);
});

watch(
  () => progressStore.finishedSeq,
  () => {
    void loadInstalledModels();
  }
);

onBeforeUnmount(() => {
  window.removeEventListener('focus', onWindowFocus);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  isRecording.value = false;
  isPressing.value = false;
  releasePending = false;
  cleanupInput();
  recordedChunks = [];
  wordsResizeObserver?.disconnect();
  wordsResizeObserver = null;
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  modelsRequestSeq += 1;
});
</script>
