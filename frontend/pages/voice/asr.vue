<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6">
      <h1>{{ t('voice.pages.asr.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.subtitle') }}</p>
    </div>

    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VAlert v-if="actionError" variant="error" :title="actionError" />
      <VAlert v-if="savedMessage" variant="success" :title="savedMessage" />

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.settings.asrSection') }}</h2>
        <p class="mt-2 text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.saveHint') }}</p>

        <div class="mt-4 grid grid-cols-1 items-start gap-3 md:grid-cols-2">
          <VSelect
            :model-value="providerLabel"
            :items="providerOptions"
            :label="t('voice.settings.provider')"
            hide-message
            @change="onProviderChange"
          />
          <div class="flex flex-col gap-2">
            <VSelect
              :model-value="modelLabel"
              :items="modelOptions"
              :label="t('voice.settings.model')"
              hide-message
              @change="onModelChange"
            />
            <p v-if="isLoadingModels" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{ t('voice.pages.asr.modelsLoading') }}
            </p>
            <p v-else-if="modelsError" class="text-xs text-red-600 dark:text-red-400">{{ modelsError }}</p>
            <p
              v-else-if="form.asr.provider === 'sherpa' && modelsLoaded && !availableModels.length"
              class="text-xs text-gray-dark-30 dark:text-gray-light-10"
            >
              {{ t('voice.pages.asr.noModels') }}
            </p>
            <p v-if="form.asr.model === GIGAAM_MODEL" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{ t('voice.pages.asr.bilingualHint') }}
            </p>
            <p v-if="isParakeetModel(form.asr.model)" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{ t('voice.pages.asr.parakeetHint') }}
            </p>
            <button
              v-if="form.asr.provider === 'sherpa'"
              type="button"
              class="self-start text-xs font-medium text-cyan-main hover:underline disabled:cursor-default disabled:opacity-60"
              :disabled="isLoadingModels"
              @click="onRefreshModels"
            >
              {{ t('voice.pages.asr.refreshModels') }}
            </button>
          </div>
          <div v-if="showLanguage" class="flex flex-col gap-2">
            <VSelect
              :model-value="languageLabel"
              :items="languageOptions"
              :label="t('voice.settings.language')"
              hide-message
              @change="onLanguageChange"
            />
            <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.languageHint') }}</p>
          </div>
          <div class="flex flex-col gap-2" :class="showLanguage ? '' : 'md:col-span-2'">
            <VTextField
              v-model="form.asr.url"
              :label="t('voice.settings.url')"
              :title="t('voice.pages.asr.urlHint')"
              hide-message
            />
            <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.urlHint') }}</p>
          </div>
        </div>

        <div class="mt-4">
          <h3 class="text-sm font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.asr.dictionaryTitle') }}</h3>
          <div class="mt-2 flex flex-col gap-4">
            <div class="flex flex-col gap-2">
              <div ref="wordInputWrap" @keydown.enter.prevent="addWord">
                <VTextField
                  v-model="newWord"
                  :label="t('voice.pages.asr.wordAddLabel')"
                  :placeholder="t('voice.pages.asr.wordAddPlaceholder')"
                  hide-message
                />
              </div>
              <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.wordAddHint') }}</p>
              <div v-if="dictionaryWords.length" class="flex items-start gap-2">
                <div
                  ref="wordsRowRef"
                  class="min-w-0 flex-1"
                  :class="wordsExpanded ? 'flex flex-wrap gap-2' : 'flex flex-nowrap gap-2 overflow-hidden'"
                >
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
                  <VIcon
                    name="chevron-down"
                    class="size-3 transition-transform"
                    :class="wordsExpanded ? 'rotate-180' : ''"
                  />
                </button>
              </div>
              <p v-else class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                {{ t('voice.pages.asr.customWordsEmpty') }}
              </p>
            </div>
            <div class="flex flex-col gap-2">
              <VTextarea
                v-model="form.asr.replacements"
                :label="t('voice.pages.asr.replacementsLabel')"
                :placeholder="t('voice.pages.asr.replacementsPlaceholder')"
                :rows="2"
                hide-message
              />
              <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.replacementsHint') }}</p>
            </div>
          </div>
        </div>

        <VoiceApiKeyField
          v-if="showApiKey"
          class="mt-4"
          :model-value="form.asr.apiKey"
          :label="t('voice.settings.apiKey')"
          :placeholder="hasSavedApiKey ? t('voice.settings.apiKeySaved') : t('voice.settings.apiKeyPlaceholder')"
          :has-api-key="hasSavedApiKey"
          :is-clearing="clearFlags.asr"
          @update:model-value="onApiKeyInput('asr', $event)"
          @request-clear="requestClearApiKey('asr')"
        />

        <div class="mt-4 flex flex-wrap items-center gap-4">
          <VButton color="blue" :loading="isSaving" :disabled="isSaving" @click="onSave">
            {{ isSaving ? t('voice.settings.saving') : t('voice.settings.save') }}
          </VButton>
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.asr.checkTitle') }}</h2>

        <div class="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div class="flex flex-col gap-3">
            <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{ t('voice.pages.asr.checkHint') }}
              {{ t('voice.pages.asr.limitHint', { seconds: MAX_RECORDING_SECONDS }) }}
            </p>

            <div class="flex flex-wrap items-center gap-3">
              <button
                type="button"
                class="inline-flex h-12 min-w-52 touch-none select-none items-center justify-center gap-2 rounded-lg px-5 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-main disabled:cursor-not-allowed disabled:opacity-50"
                :class="isRecording ? 'bg-red-600 text-white' : 'bg-cyan-main text-white hover:bg-blue-main'"
                :disabled="isRecognizing"
                :aria-pressed="isRecording"
                :aria-label="buttonLabel"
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
                <VIcon :name="isRecording ? 'stop-circle' : 'speaker'" class="size-5" />
                {{ buttonLabel }}
              </button>

              <span v-if="isRecording" class="text-sm text-red-600 dark:text-red-300">
                <span class="sr-only" role="status" aria-live="polite">{{ t('voice.pages.asr.recordingLive') }}</span>
                <span aria-hidden="true">{{ t('voice.pages.asr.recording', { seconds: recordSeconds.toFixed(1) }) }}</span>
              </span>
              <span v-else-if="isRecognizing" class="text-sm text-indigo-600 dark:text-indigo-300" role="status" aria-live="polite">
                {{ t('voice.pages.asr.recognizing') }}
              </span>
              <span v-else-if="recordedBase64" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                {{ t('voice.pages.asr.recorded', { seconds: recordedDurationSec.toFixed(1), size: formatKb(recordedBytes) }) }}
              </span>
            </div>

            <VAlert v-if="recordError" variant="error" :title="recordError" />
            <VAlert v-if="recognizeError" variant="error" :title="recognizeError" />
          </div>

          <VCard variant="outline" padding="lg" class="min-h-64">
            <div v-if="recognizedText" class="flex flex-col gap-2">
              <VoiceCodeBlock
                :text="recognizedText"
                :label="t('voice.pages.asr.resultTitle')"
              />
            </div>
            <div v-else-if="hasRecognized" class="flex min-h-48 items-center justify-center">
              <VAlert variant="warning" :title="t('voice.pages.asr.emptyResult')" />
            </div>
            <div v-else class="flex min-h-48 items-center justify-center">
              <p class="text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.asr.resultEmpty') }}</p>
            </div>
          </VCard>
        </div>
      </VCard>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VSelect, VTextarea, VTextField, VIcon } from 'vuesp-components/components';

import VoiceApiKeyField from '@/components/voice/VoiceApiKeyField.vue';
import VoiceCodeBlock from '@/components/voice/VoiceCodeBlock.vue';
import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { api } from '@/utils/helpers.ts';
import {
  VOICE_INPUT_SAMPLE_RATE,
  concatFloat32,
  encodePcm16Base64,
  resampleTo16k,
} from '@/utils/voiceAudio.ts';
import {
  voiceProviderLabel,
  voiceProviderModels,
  voiceProviderOptions,
  voiceAsrLanguageOptions,
  parseDictionaryWords,
  serializeDictionaryWords,
  supportsAsrLanguage,
  isLocalProviderUrl,
  resolveProviderUrl,
  VOICE_ASR_KNOWN_URLS,
  VOICE_ASR_PROVIDER_DEFAULTS,
} from '@/utils/voiceSettings.ts';
import type {
  IVoiceLabAsrModelsResponse,
  IVoiceLabAsrResponse,
  IVoiceSelectOption,
} from '@/types/voice.ts';
import type { TVoiceAsrProvider } from '@root/shared/voiceSettings.ts';

const ASR_PROVIDERS: readonly TVoiceAsrProvider[] = ['sherpa', 'openai'];
const GIGAAM_MODEL = 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28';
const ASR_MODEL_LABEL_KEYS: Record<string, string> = {
  'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16': 'voice.pages.asr.modelLabels.zipformerSmallInt8',
  'sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16': 'voice.pages.asr.modelLabels.zipformerSmall',
  [GIGAAM_MODEL]: 'voice.pages.asr.modelLabels.gigaamV4RuEn',
  'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8': 'voice.pages.asr.modelLabels.parakeetTdtV3',
  'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8': 'voice.pages.asr.modelLabels.parakeetUltra',
};
const PROCESSOR_BUFFER_SIZE = 2_048;
const MAX_RECORDING_SECONDS = 60;
const MAX_RECORDING_MS = MAX_RECORDING_SECONDS * 1_000;

const { t } = useI18n();
const {
  form,
  catalog,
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
const availableModels = ref<string[]>([]);
const isLoadingModels = ref(false);
const modelsError = ref('');
const modelsLoaded = ref(false);
const newWord = ref('');
const wordsExpanded = ref(false);
const wordsOverflow = ref(false);
const wordInputWrap = useTemplateRef<HTMLElement>('wordInputWrap');
const wordsRowRef = useTemplateRef<HTMLElement>('wordsRowRef');
let wordsResizeObserver: ResizeObserver | null = null;

let releasePending = false;
let inputContext: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let processorNode: ScriptProcessorNode | null = null;
let recordTimer: ReturnType<typeof setInterval> | null = null;
let recordStartedAt = 0;
let recordedChunks: Float32Array[] = [];
let modelsRequestSeq = 0;
let modelsLoadTimer: ReturnType<typeof setTimeout> | null = null;

const providerOptions = computed<IVoiceSelectOption[]>(() =>
  voiceProviderOptions('asr', ASR_PROVIDERS, t),
);
const providerLabel = computed(() => voiceProviderLabel('asr', form.value.asr.provider, t));
const catalogModels = computed(() => voiceProviderModels(catalog.value, 'asr', form.value.asr.provider));
const asrModelLabel = (model: string): string => {
  const key = ASR_MODEL_LABEL_KEYS[model];
  return key ? t(key) : model;
};
const isParakeetModel = (model: string): boolean =>
  model.startsWith('sherpa-onnx-nemo-parakeet-');
const modelOptions = computed<IVoiceSelectOption[]>(() => {
  const source = form.value.asr.provider === 'openai' ? catalogModels.value : availableModels.value;
  const options = [...source];
  const current = form.value.asr.model.trim();
  if (current && !options.includes(current)) options.unshift(current);
  return options.map(model => ({ name: asrModelLabel(model), value: model }));
});
const modelLabel = computed(() =>
  modelOptions.value.find(item => item.value === form.value.asr.model)?.name
  ?? asrModelLabel(form.value.asr.model),
);
const showLanguage = computed(() =>
  supportsAsrLanguage(form.value.asr.provider, form.value.asr.model),
);
const languageValue = computed(() => form.value.asr.language.trim() || 'auto');
const languageOptions = computed<IVoiceSelectOption[]>(() =>
  voiceAsrLanguageOptions(t, languageValue.value),
);
const languageLabel = computed(() =>
  languageOptions.value.find(item => item.value === languageValue.value)?.name
  ?? languageValue.value,
);
const dictionaryWords = computed(() => parseDictionaryWords(form.value.asr.customWords));
const showApiKey = computed(() => form.value.asr.provider === 'openai' && !isLocalProviderUrl(form.value.asr.url));
const hasSavedApiKey = computed(() =>
  Boolean(form.value.asr.hasApiKey) && form.value.asr.provider === savedProviders.value.asr,
);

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
  form.value.asr.provider = provider;
  form.value.asr.url = resolveProviderUrl(form.value.asr.url, defaults.url, VOICE_ASR_KNOWN_URLS);
  const loadedForProvider = provider === 'sherpa' ? availableModels.value : [];
  form.value.asr.model = loadedForProvider.length > 0 && !loadedForProvider.includes(defaults.model)
    ? loadedForProvider[0]!
    : defaults.model;
  form.value.asr.language = defaults.language;
};

const onModelChange = (item: IVoiceSelectOption): void => {
  form.value.asr.model = item.value;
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
  const total = children.reduce((sum, child) => sum + child.getBoundingClientRect().width, 0)
    + gap * Math.max(0, children.length - 1);
  const available = row.clientWidth;
  const overflows = available > 0
    ? total > available + 1
    : dictionaryWords.value.length > 3;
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
  const seen = new Set(existing.map(word => word.toLowerCase()));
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
  const remaining = dictionaryWords.value.filter(item => item.toLowerCase() !== key);
  form.value.asr.customWords = serializeDictionaryWords(remaining);
  void nextTick(updateWordsOverflow);
};

const toggleWordsExpanded = (): void => {
  wordsExpanded.value = !wordsExpanded.value;
  void nextTick(updateWordsOverflow);
};

const clearModelsTimer = (): void => {
  if (modelsLoadTimer) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
};

const loadModels = async (seq: number): Promise<void> => {
  if (form.value.asr.provider !== 'sherpa') return;
  isLoadingModels.value = true;
  modelsError.value = '';
  modelsLoaded.value = false;
  try {
    const apiKey = showApiKey.value
      ? (clearFlags.value.asr ? null : form.value.asr.apiKey.trim())
      : undefined;
    const response = await api.post<IVoiceLabAsrModelsResponse>('/voice/lab/asr/models', {
      body: JSON.stringify({
        provider: form.value.asr.provider,
        url: form.value.asr.url,
        ...(apiKey !== undefined ? { apiKey } : {}),
      }),
    });
    if (seq !== modelsRequestSeq) return;
    availableModels.value = Array.isArray(response.models)
      ? response.models.filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
      : [];
    modelsLoaded.value = true;
  } catch (error) {
    if (seq !== modelsRequestSeq) return;
    availableModels.value = [];
    modelsLoaded.value = false;
    modelsError.value = error instanceof Error && error.message
      ? error.message
      : t('voice.pages.asr.modelsError');
  } finally {
    if (seq === modelsRequestSeq) isLoadingModels.value = false;
  }
};

const scheduleLoadModels = (delayMs = 0): void => {
  clearModelsTimer();
  modelsRequestSeq += 1;
  const seq = modelsRequestSeq;
  if (form.value.asr.provider !== 'sherpa') {
    availableModels.value = [];
    modelsLoaded.value = false;
    modelsError.value = '';
    isLoadingModels.value = false;
    return;
  }
  if (delayMs <= 0) {
    void loadModels(seq);
    return;
  }
  modelsLoadTimer = setTimeout(() => {
    modelsLoadTimer = null;
    void loadModels(seq);
  }, delayMs);
};

const onRefreshModels = (): void => {
  scheduleLoadModels(0);
};

watch(
  () => [isLoading.value, form.value.asr.provider, form.value.asr.url] as const,
  ([loading, provider, url], previous) => {
    if (loading) return;
    const providerOrLoadChanged = !previous || previous[0] !== loading || previous[1] !== provider;
    if (providerOrLoadChanged) {
      scheduleLoadModels(0);
      return;
    }
    if (previous[2] !== url) scheduleLoadModels(350);
  },
  { immediate: true },
);

watch(wordsRowRef, element => {
  observeWordsRow(element);
});

watch(dictionaryWords, () => {
  void nextTick(updateWordsOverflow);
});

watch(wordsExpanded, () => {
  void nextTick(updateWordsOverflow);
});

const onSave = async (): Promise<void> => {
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
    if (
      error instanceof DOMException
      && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
    ) {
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
        language: form.value.asr.language,
        provider: form.value.asr.provider,
        url: form.value.asr.url,
        model: form.value.asr.model,
        customWords: form.value.asr.customWords,
        replacements: form.value.asr.replacements,
        ...(apiKey ? { apiKey } : {}),
      }),
    });
    recognizedText.value = typeof response.text === 'string' ? response.text : '';
    hasRecognized.value = true;
  } catch (error) {
    recognizeError.value = error instanceof Error && error.message
      ? error.message
      : t('voice.pages.asr.errorFallback');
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

onBeforeUnmount(() => {
  isRecording.value = false;
  isPressing.value = false;
  releasePending = false;
  cleanupInput();
  recordedChunks = [];
  clearModelsTimer();
  modelsRequestSeq += 1;
  wordsResizeObserver?.disconnect();
  wordsResizeObserver = null;
});
</script>
