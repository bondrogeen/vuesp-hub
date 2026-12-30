<template>
  <div>
    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VCard variant="glass" padding="lg">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.settings.llmSection') }}</h2>
          <div class="flex items-center gap-2">
            <VButton v-if="form.llm.provider !== 'openai'" type="icon" color="blue" :title="t('voice.pages.models.addModel')" :aria-label="t('voice.pages.models.addModel')" @click="onAddModel">
              <VIcon name="add" class="size-4" />
            </VButton>
            <VButton type="icon" color="blue" :loading="isSaving" :disabled="isSaving || !canSave" :title="saveButtonTitle" :aria-label="saveButtonTitle" @click="onSave">
              <VIcon v-if="!isSaving" name="save" class="size-4" />
            </VButton>
          </div>
        </div>

        <div class="mt-4 flex flex-col gap-4">
          <div class="grid grid-cols-3 gap-4">
            <VSelect class="w-full" :model-value="serviceLabel" :items="serviceOptions" :label="t('voice.pages.llm.service')" hide-message @change="onServiceChange" />
          </div>

          <div class="grid grid-cols-3 gap-4">
            <VTextField v-model="form.llm.url" class="min-w-0 md:flex-1" :label="t('voice.settings.url')" :placeholder="urlPlaceholder" hide-message />

            <VTextField
              v-if="showApiKey"
              :model-value="form.llm.apiKey"
              type="password"
              autocomplete="off"
              class="min-w-0 md:flex-1"
              :label="t('voice.settings.apiKey')"
              :placeholder="clearFlags.llm ? t('voice.settings.apiKeyWillClear') : hasSavedApiKey ? t('voice.settings.apiKeySaved') : t('voice.settings.apiKeyPlaceholder')"
              hide-message
              @update:model-value="onApiKeyInput('llm', $event)"
            />
            <VSelect
              class="w-full min-w-0 md:w-[200px] md:flex-none"
              :model-value="llmModelSelectLabel"
              :items="llmModelSelectOptions"
              :label="t('voice.settings.model')"
              hide-message
              :disabled="isLlmModelPickerDisabled"
              @change="onLlmModelSelect"
            />
          </div>

          <VoiceConnectionBar section="llm" :is-ready="isLlmConnectionReady" :state="connectionState" :models-count="availableLlmModels.length" @check="onCheckConnection" />

          <p v-if="llmModelHint" class="text-xs text-amber-600 dark:text-amber-300" role="status">
            {{ llmModelHint }}
          </p>

          <section class="flex flex-col gap-4">
            <VButton
              variant="ghost"
              color="gray"
              size="sm"
              class="self-start justify-start"
              :aria-expanded="isAdvancedOpen"
              aria-controls="llm-advanced-settings"
              @click="isAdvancedOpen = !isAdvancedOpen"
            >
              {{ t('voice.pages.llm.advanced') }}
              <VIcon name="chevron-down" class="size-4 transition-transform" :class="isAdvancedOpen ? 'rotate-180' : ''" aria-hidden="true" />
            </VButton>
            <div v-show="isAdvancedOpen" id="llm-advanced-settings" class="flex flex-col gap-4">
              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <VTextField :model-value="form.llm.temperature" :label="t('voice.settings.temperature')" type="number" hide-message @update:model-value="onTemperatureInput" />
                <VTextField :model-value="form.llm.topP" :label="t('voice.pages.llm.topP')" type="number" hide-message @update:model-value="onTopPInput" />
                <VTextField :model-value="form.llm.maxTokens" :label="t('voice.pages.llm.maxTokens')" type="number" hide-message @update:model-value="onMaxTokensInput" />
                <template v-if="form.llm.provider === 'ollama'">
                  <VTextField :model-value="form.llm.numCtx" :label="t('voice.pages.llm.numCtx')" type="number" hide-message @update:model-value="onNumCtxInput" />
                  <VTextField v-model="form.llm.keepAlive" :label="t('voice.pages.llm.keepAlive')" hide-message />
                </template>
              </div>

              <VTextarea v-model="form.llm.systemPrompt" :label="t('voice.settings.systemPrompt')" :rows="4" hide-message />

              <div class="flex items-center gap-2">
                <VCheckbox :model-value="form.llm.toolsEnabled" @update:model-value="form.llm.toolsEnabled = $event" />
                <span class="text-sm text-gray-dark-40 dark:text-white">{{ t('voice.settings.toolsEnabled') }}</span>
              </div>

              <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <VTextarea v-model="form.llm.extraHeaders" :label="t('voice.pages.llm.extraHeaders')" :rows="2" :error="extraHeadersError || undefined" mono />
                <VTextarea v-model="form.llm.extraBody" :label="t('voice.pages.llm.extraBody')" :rows="2" :error="extraBodyError || undefined" mono />
              </div>
            </div>
          </section>
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.llm.chatTitle') }}</h2>

        <div class="mt-4 flex flex-col gap-4">
          <VCard variant="outline" padding="lg" class="min-h-32">
            <div ref="chatListRef" role="log" aria-live="polite" class="flex max-h-64 min-h-24 flex-col gap-2 overflow-y-auto">
              <div
                v-for="(message, index) in chatMessages"
                :key="index"
                class="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm"
                :class="message.role === 'user' ? 'ml-auto bg-cyan-main/10 text-gray-dark-40 dark:bg-cyan-main/15 dark:text-white' : 'glass-inset text-gray-dark-40 dark:text-white'"
              >
                {{ message.content }}
              </div>
              <div v-if="isChatSending" class="glass-inset max-w-[85%] self-start whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm text-gray-dark-30 dark:text-gray-light-10">
                {{ t('voice.pages.llm.chatThinking') }}
              </div>
              <div v-if="!chatMessages.length && !isChatSending" class="flex min-h-24 items-center justify-center">
                <p class="text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.llm.chatEmpty') }}</p>
              </div>
            </div>
          </VCard>

          <VAlert v-if="chatError" variant="error" :title="chatError" />

          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <div ref="chatInputWrap" class="min-w-0 flex-1">
                <VTextField
                  v-model="chatInput"
                  :label="t('voice.pages.llm.chatInputLabel')"
                  :placeholder="t('voice.pages.llm.chatPlaceholder')"
                  hide-message
                  :disabled="isChatSending"
                  @enter="sendChat"
                />
              </div>
              <VButton
                type="icon"
                class="shrink-0"
                :color="isRecording ? 'red' : 'blue'"
                :class="isRecording ? 'border-red-main/70 bg-red-main/10 text-red-main dark:border-red-main/40' : 'border-blue-main/40 text-blue-main'"
                :loading="isRecognizing"
                :disabled="chatMicDisabled"
                :title="chatMicLabel"
                :aria-label="chatMicLabel"
                :aria-pressed="isRecording"
                @pointerdown.prevent="onChatMicPressStart"
                @pointerup="onChatMicPressEnd"
                @pointercancel="onChatMicPressEnd"
                @pointerleave="onChatMicPressEnd"
                @keydown.space.prevent="onChatMicKeyDown"
                @keyup.space.prevent="onChatMicPressEnd"
                @keydown.enter.prevent="onChatMicKeyDown"
                @keyup.enter.prevent="onChatMicPressEnd"
                @contextmenu.prevent
              >
                <VIcon v-if="!isRecognizing" name="microphone" class="size-4" :icons="VOICE_ICON_EXTRAS" />
              </VButton>
              <VButton color="blue" class="shrink-0" :loading="isChatSending" :disabled="isChatSending || !chatInput.trim()" @click="sendChat">
                {{ isChatSending ? t('voice.pages.llm.chatSending') : t('voice.pages.llm.chatSend') }}
              </VButton>
            </div>

            <p v-if="isRecording" class="text-xs text-red-600 dark:text-red-300" role="status" aria-live="polite">
              {{ t('voice.pages.llm.chatMicRecording', { seconds: recordSeconds.toFixed(1) }) }}
            </p>
            <p v-else-if="isRecognizing" class="text-xs text-indigo-600 dark:text-indigo-300" role="status" aria-live="polite">
              {{ t('voice.pages.llm.chatMicRecognizing') }}
            </p>
          </div>
        </div>
      </VCard>
    </div>

    <VoiceModelInstallDialog v-if="isModelInstallOpen" kind="llm" @started="isModelInstallOpen = false" @close="isModelInstallOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VCheckbox, VSelect, VTextarea, VTextField, VIcon } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';

import VoiceConnectionBar from '@/components/voice/VoiceConnectionBar.vue';
import VoiceModelInstallDialog from '@/components/voice/VoiceModelInstallDialog.vue';
import { useVoiceClipRecorder, type TVoiceClipRecorderErrorKey } from '@/composables/useVoiceClipRecorder.ts';
import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { api } from '@/utils/helpers.ts';
import { VOICE_INPUT_SAMPLE_RATE } from '@/utils/voiceAudio.ts';
import { VOICE_ICON_EXTRAS } from '@/utils/voiceIconExtras.ts';
import { findInstalledVoiceModel } from '@/utils/voiceModels.ts';
import { insertVoiceTranscript } from '@/utils/voiceTranscript.ts';
import { VOICE_SAVE_BLOCK_REASON_KEYS, checkVoiceSaveAvailability, parseFiniteNumber, isLocalProviderUrl, type TVoiceConnectionState } from '@/utils/voiceSettings.ts';
import type {
  IVoiceLabAsrRequest,
  IVoiceLabAsrResponse,
  IVoiceLabLlmChatMessage,
  IVoiceLabLlmChatRequest,
  IVoiceLabLlmChatResponse,
  IVoiceLabLlmModelsResponse,
  IVoiceSelectOption,
  IVoiceSettingsResponse,
} from '@/types/voice.ts';
import type { IVoiceModelsOverviewResponse } from '@/types/voiceModels.ts';
import { parseHeaderObject, parseJsonObject, type IVoiceAsrSettings, type TVoiceLlmProvider } from '@root/shared/voiceSettings.ts';

interface ILlmService {
  key: string;
  labelKey: string;
  provider: TVoiceLlmProvider;
  url: string;
  model: string;
}

interface IVoiceModelOption {
  name: string;
  value: string;
  loaded: boolean;
}

const TOAST_ERROR_DURATION_MS = 8000;
const MODEL_AUTOLOAD_DEBOUNCE_MS = 500;
const MAX_CHAT_MESSAGES = 20;
const LLM_SERVICES: readonly ILlmService[] = [
  {
    key: 'ollama',
    labelKey: 'voice.pages.llm.presets.ollama',
    provider: 'ollama',
    url: 'http://127.0.0.1:11434',
    model: '',
  },
  {
    key: 'lmstudio',
    labelKey: 'voice.pages.llm.presets.lmstudio',
    provider: 'openai',
    url: 'http://127.0.0.1:1234/v1',
    model: '',
  },
  {
    key: 'llamacpp',
    labelKey: 'voice.pages.llm.presets.llamacpp',
    provider: 'openai',
    url: 'http://127.0.0.1:8080/v1',
    model: '',
  },
  {
    key: 'vllm',
    labelKey: 'voice.pages.llm.presets.vllm',
    provider: 'openai',
    url: 'http://127.0.0.1:8000/v1',
    model: '',
  },
  {
    key: 'openai',
    labelKey: 'voice.pages.llm.presets.openai',
    provider: 'openai',
    url: 'https://api.openai.com/v1',
    model: '',
  },
  {
    key: 'deepseek',
    labelKey: 'voice.pages.llm.presets.deepseek',
    provider: 'openai',
    url: 'https://api.deepseek.com/v1',
    model: '',
  },
  {
    key: 'custom-openai',
    labelKey: 'voice.pages.llm.presets.customOpenai',
    provider: 'openai',
    url: '',
    model: '',
  },
];

const { t } = useI18n();

const { form, savedSettings, isLoading, loadError, isSaving, clearFlags, savedProviders, save, onApiKeyInput } = useVoiceSettingsPage();
const toast = useToast();

const isAdvancedOpen = ref(false);
const isModelInstallOpen = ref(false);
const serverModels = ref<string[]>([]);
const loadedInMemory = ref<string[]>([]);
const isLoadingModels = ref(false);
const connectionState = ref<TVoiceConnectionState>('idle');
const chatMessages = ref<IVoiceLabLlmChatMessage[]>([]);
const chatInput = ref('');
const isChatSending = ref(false);
const chatError = ref('');
const chatListRef = useTemplateRef<HTMLElement>('chatListRef');
const chatInputWrap = useTemplateRef<HTMLElement>('chatInputWrap');
const isRecognizing = ref(false);

let modelsLoadTimer: ReturnType<typeof setTimeout> | null = null;
let modelsRequestSeq = 0;
let isSettingsReady = false;
let lastAutoLoadKey = '';
let lastApiKeyStateKey = '';
let isUnmounted = false;
let chatSelectionAtStart: { start: number; end: number } | null = null;

const getChatInputElement = (): HTMLInputElement | null => chatInputWrap.value?.querySelector<HTMLInputElement>('input') ?? null;

const captureChatSelection = (): { start: number; end: number } | null => {
  const input = getChatInputElement();
  if (!input || document.activeElement !== input) return null;
  if (typeof input.selectionStart !== 'number' || typeof input.selectionEnd !== 'number') return null;
  return { start: input.selectionStart, end: input.selectionEnd };
};

const insertRecognizedChatText = (rawText: string): void => {
  const text = rawText.trim();
  if (!text) return;
  const input = getChatInputElement();
  let start: number | null = null;
  let end: number | null = null;
  if (input && document.activeElement === input && typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
    start = input.selectionStart;
    end = input.selectionEnd;
  } else if (chatSelectionAtStart) {
    start = chatSelectionAtStart.start;
    end = chatSelectionAtStart.end;
  }
  const result = insertVoiceTranscript(chatInput.value, text, start, end);
  chatInput.value = result.value;
  chatSelectionAtStart = null;
  void nextTick(() => {
    const field = getChatInputElement();
    if (!field) return;
    field.focus();
    field.setSelectionRange(result.caretPosition, result.caretPosition);
  });
};

const loadFreshAsrSettings = async (): Promise<IVoiceAsrSettings> => {
  try {
    const response = await api.get<IVoiceSettingsResponse>('/voice/settings');
    const asr = response.settings?.asr;
    if (asr) return asr;
  } catch {
    // Fall back to the values currently loaded in the form.
  }
  return form.value.asr;
};

const recognizeChatClip = async (pcmBase64: string): Promise<void> => {
  if (isUnmounted || isRecognizing.value) return;
  isRecognizing.value = true;
  try {
    const asr = await loadFreshAsrSettings();
    if (isUnmounted) return;
    if (asr.provider === 'sherpa') {
      try {
        const overview = await api.get<IVoiceModelsOverviewResponse>('/voice/models/');
        if (isUnmounted) return;
        const installed = Array.isArray(overview.installed) ? overview.installed : [];
        if (!findInstalledVoiceModel(installed, 'asr', asr.model)) {
          toast.error(t('voice.pages.asr.modelNotInstalled'));
          return;
        }
      } catch {
        // Let the ASR endpoint report the error if the model list is unavailable.
      }
    }
    const apiKey = asr.provider === 'openai' && !isLocalProviderUrl(asr.url) && typeof asr.apiKey === 'string' ? asr.apiKey.trim() : '';
    const payload: IVoiceLabAsrRequest = {
      pcmBase64,
      sampleRate: VOICE_INPUT_SAMPLE_RATE,
      language: asr.language,
      provider: asr.provider,
      ...(asr.provider === 'openai' ? { url: asr.url } : {}),
      model: asr.model,
      customWords: asr.customWords,
      replacements: asr.replacements,
      ...(apiKey ? { apiKey } : {}),
    };
    const response = await api.post<IVoiceLabAsrResponse>('/voice/lab/asr', {
      body: JSON.stringify(payload),
    });
    if (isUnmounted) return;
    const text = typeof response.text === 'string' ? response.text : '';
    if (text.trim()) insertRecognizedChatText(text);
  } catch (error) {
    if (isUnmounted) return;
    const message = error instanceof Error && error.message.trim() ? error.message.trim() : '';
    toast.error(message || t('voice.pages.asr.errorFallback'));
  } finally {
    chatSelectionAtStart = null;
    if (!isUnmounted) isRecognizing.value = false;
  }
};

const handleClipError = (key: TVoiceClipRecorderErrorKey): void => {
  if (isUnmounted) return;
  toast.error(t(key));
};

const {
  isRecording,
  recordSeconds,
  onPressStart: startClipPress,
  onPressEnd: endClipPress,
  dispose: disposeClipRecorder,
} = useVoiceClipRecorder({
  onRecorded: (pcmBase64) => recognizeChatClip(pcmBase64),
  onError: handleClipError,
});

const chatMicDisabled = computed(() => isChatSending.value || isRecognizing.value);
const chatMicLabel = computed(() => {
  if (isRecognizing.value) return t('voice.pages.llm.chatMicRecognizing');
  if (isRecording.value) return t('voice.pages.llm.chatMicReleaseTitle');
  return t('voice.pages.llm.chatMicTitle');
});

const onChatMicPressStart = (): void => {
  if (isUnmounted || isChatSending.value || isRecognizing.value) return;
  chatSelectionAtStart = captureChatSelection();
  startClipPress();
};

const onChatMicPressEnd = (): void => endClipPress();

const onChatMicKeyDown = (event: KeyboardEvent): void => {
  if (event.repeat) return;
  onChatMicPressStart();
};

const serviceOptions = computed<IVoiceSelectOption[]>(() => LLM_SERVICES.map((service) => ({ name: t(service.labelKey), value: service.key })));
const safeUrlOrigin = (url: string): string => {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).origin;
  } catch {
    return '';
  }
};

const showApiKey = computed(() => form.value.llm.provider === 'openai' && !isLocalProviderUrl(form.value.llm.url));
const hasSavedApiKey = computed(() => {
  if (!form.value.llm.hasApiKey) return false;
  if (clearFlags.value.llm) return false;
  if (form.value.llm.provider !== 'openai' || savedProviders.value.llm !== 'openai') return false;
  const currentOrigin = safeUrlOrigin(form.value.llm.url);
  const savedOrigin = safeUrlOrigin(savedSettings.value?.llm.url ?? '');
  return Boolean(currentOrigin) && currentOrigin === savedOrigin;
});
const isLlmConnectionReady = computed<boolean>(() => {
  const llm = form.value.llm;
  const url = llm.url.trim();
  if (!url) return false;
  if (llm.provider !== 'openai') return true;
  if (isLocalProviderUrl(url)) return true;
  const hasEnteredKey = !clearFlags.value.llm && llm.apiKey.trim().length > 0;
  return hasEnteredKey || hasSavedApiKey.value;
});
const isLlmModelPickerDisabled = computed<boolean>(() => {
  const provider = form.value.llm.provider;
  if (provider === 'ollama') {
    return !form.value.llm.url.trim() || isLoadingModels.value;
  }
  if (provider === 'openai') {
    return !isLlmConnectionReady.value || isLoadingModels.value;
  }
  return false;
});
const urlPlaceholder = computed(() => (form.value.llm.provider === 'openai' ? t('voice.pages.llm.openaiUrlExample') : t('voice.pages.llm.ollamaUrlExample')));

const normalizePresetUrl = (provider: TVoiceLlmProvider, url: string): string => {
  let normalized = url.trim().replace(/\/+$/, '').toLowerCase();
  if (provider === 'ollama') normalized = normalized.replace(/\/v1$/, '');
  return normalized;
};

const modelsLoadKey = (provider: TVoiceLlmProvider, url: string): string => `${provider}|${normalizePresetUrl(provider, url)}`;

const endpointChanged = (oldProvider: TVoiceLlmProvider, oldUrl: string, newProvider: TVoiceLlmProvider, newUrl: string): boolean =>
  oldProvider !== newProvider || safeUrlOrigin(oldUrl) !== safeUrlOrigin(newUrl);

const selectedServiceKey = computed(() => {
  const provider = form.value.llm.provider;
  if (provider === 'ollama') return 'ollama';
  if (provider === 'openai') {
    const url = normalizePresetUrl(provider, form.value.llm.url);
    const matched = LLM_SERVICES.find((service) => service.key !== 'custom-openai' && service.provider === 'openai' && normalizePresetUrl(service.provider, service.url) === url);
    if (matched) return matched.key;
  }
  return 'custom-openai';
});

const serviceLabel = computed(() => serviceOptions.value.find((item) => item.value === selectedServiceKey.value)?.name ?? t('voice.pages.llm.presets.customOpenai'));

const isDirty = computed(() => {
  const saved = savedSettings.value;
  if (!saved) return false;
  if (clearFlags.value.llm) return true;
  return JSON.stringify(form.value.llm) !== JSON.stringify(saved.llm);
});

const availableLlmModels = computed<string[]>(() => {
  const seen = new Set<string>();
  const models: string[] = [];
  const add = (model: string): void => {
    const trimmed = model.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    models.push(trimmed);
  };
  for (const model of loadedInMemory.value) add(model);
  for (const model of serverModels.value) add(model);
  return models;
});

const saveAvailability = computed(() =>
  checkVoiceSaveAvailability({
    isLocal: false,
    model: form.value.llm.model,
    isLocalModelInstalled: false,
    isConnectionReady: isLlmConnectionReady.value,
    connectionState: connectionState.value,
    availableModels: availableLlmModels.value,
    isDirty: isDirty.value,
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

const modelOptions = computed<IVoiceModelOption[]>(() => {
  const loadedSet = new Set(loadedInMemory.value.map((item) => item.trim()));
  const options: IVoiceModelOption[] = availableLlmModels.value.map((model) => ({
    name: model,
    value: model,
    loaded: loadedSet.has(model),
  }));
  const current = form.value.llm.model.trim();
  if (current && !options.some((item) => item.value === current) && (connectionState.value === 'error' || (!isLoadingModels.value && availableLlmModels.value.length === 0))) {
    options.push({ name: current, value: current, loaded: loadedSet.has(current) });
  }
  return options;
});

const llmModelHint = computed<string>(() => {
  if (connectionState.value !== 'ok') return '';
  if (availableLlmModels.value.length === 0) return t('voice.pages.llm.noServerModels');
  if (!form.value.llm.model.trim()) return t('voice.pages.llm.chooseModelFromServer');
  return '';
});

const llmModelSelectOptions = computed<IVoiceSelectOption[]>(() => modelOptions.value.map(({ name, value }) => ({ name, value })));

const llmModelSelectLabel = computed<string>(() => {
  const current = form.value.llm.model.trim();
  const match = llmModelSelectOptions.value.find((item) => item.value === current);
  return match?.name ?? current;
});

const onLlmModelSelect = (item: IVoiceSelectOption): void => {
  form.value.llm.model = item.value;
};

const resetModelsState = (): void => {
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  modelsRequestSeq += 1;
  serverModels.value = [];
  loadedInMemory.value = [];
  isLoadingModels.value = false;
  connectionState.value = 'idle';
};

const scheduleModelsLoad = (delay = MODEL_AUTOLOAD_DEBOUNCE_MS): void => {
  if (!isLlmConnectionReady.value) {
    resetModelsState();
    return;
  }
  if (modelsLoadTimer !== null) clearTimeout(modelsLoadTimer);
  modelsRequestSeq += 1;
  isLoadingModels.value = true;
  connectionState.value = 'loading';
  modelsLoadTimer = setTimeout(() => {
    modelsLoadTimer = null;
    if (!isLlmConnectionReady.value) {
      resetModelsState();
      return;
    }
    void loadModels();
  }, delay);
};

const onCheckConnection = (): void => {
  if (!isLlmConnectionReady.value || isLoadingModels.value) return;
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  void loadModels();
};

const onServiceChange = (item: IVoiceSelectOption): void => {
  const service = LLM_SERVICES.find((entry) => entry.key === item.value);
  if (!service) return;
  const previousProvider = form.value.llm.provider;
  const previousUrl = form.value.llm.url;
  if (service.key === 'custom-openai') {
    const matchesPresetUrl = LLM_SERVICES.some(
      (entry) => entry.key !== 'custom-openai' && entry.provider === 'openai' && normalizePresetUrl('openai', entry.url) === normalizePresetUrl('openai', previousUrl)
    );
    const keepUrl = previousProvider === 'openai' && previousUrl.trim().length > 0 && !matchesPresetUrl;
    form.value.llm.provider = 'openai';
    form.value.llm.url = keepUrl ? previousUrl : '';
    form.value.llm.model = '';
  } else {
    form.value.llm.provider = service.provider;
    form.value.llm.url = service.url;
    form.value.llm.model = service.model;
  }
  if (endpointChanged(previousProvider, previousUrl, form.value.llm.provider, form.value.llm.url)) {
    form.value.llm.extraHeaders = '';
    form.value.llm.extraBody = '';
    form.value.llm.keepAlive = '';
  }
  resetModelsState();
  if (isLlmConnectionReady.value) scheduleModelsLoad();
};

const onTemperatureInput = (value: string): void => {
  const parsed = parseFiniteNumber(value);
  if (parsed !== null) form.value.llm.temperature = parsed;
};

const onTopPInput = (value: string): void => {
  const parsed = parseFiniteNumber(value);
  if (parsed !== null) form.value.llm.topP = parsed;
};

const onMaxTokensInput = (value: string): void => {
  const parsed = parseFiniteNumber(value);
  if (parsed !== null) form.value.llm.maxTokens = Math.round(parsed);
};

const onNumCtxInput = (value: string): void => {
  const parsed = parseFiniteNumber(value);
  if (parsed !== null) form.value.llm.numCtx = Math.round(parsed);
};

const extraHeadersError = computed(() => {
  const raw = form.value.llm.extraHeaders;
  if (!raw.trim()) return '';
  const parsed = parseHeaderObject(raw);
  if (parsed.ok) return '';
  return parsed.error.startsWith('header "') ? t('voice.pages.llm.headersMustBeStrings') : t('voice.pages.llm.invalidJson');
});

const extraBodyError = computed(() => {
  const raw = form.value.llm.extraBody;
  if (!raw.trim()) return '';
  const parsed = parseJsonObject(raw);
  return parsed.ok ? '' : t('voice.pages.llm.invalidJson');
});

const formApiKey = (): string | null | undefined => {
  if (!showApiKey.value) return undefined;
  return clearFlags.value.llm ? null : form.value.llm.apiKey.trim();
};

const llmApiKeyStateKey = (): string => {
  if (form.value.llm.provider !== 'openai' || !showApiKey.value) return '';
  if (clearFlags.value.llm) return 'clear';
  return form.value.llm.apiKey.trim();
};

const onAddModel = (): void => {
  isModelInstallOpen.value = true;
};

const onSave = async (): Promise<void> => {
  const validationError = extraHeadersError.value || extraBodyError.value;
  if (validationError) {
    toast.error(validationError, { duration: TOAST_ERROR_DURATION_MS });
    return;
  }
  if (!canSave.value) {
    toast.error(saveBlockedReasonText.value || t('voice.settings.saveBlockedConnectionCheck'), {
      duration: TOAST_ERROR_DURATION_MS,
    });
    return;
  }
  await save();
};

const scrollChatToBottom = async (): Promise<void> => {
  await nextTick();
  const list = chatListRef.value;
  if (list) list.scrollTop = list.scrollHeight;
};

const sendChat = async (): Promise<void> => {
  const text = chatInput.value.trim();
  if (!text || isChatSending.value) return;
  const validationError = extraHeadersError.value || extraBodyError.value;
  if (validationError) {
    toast.error(validationError, { duration: TOAST_ERROR_DURATION_MS });
    return;
  }
  if (!form.value.llm.model.trim()) {
    toast.error(t('voice.pages.llm.chooseModelFromServer'), { duration: TOAST_ERROR_DURATION_MS });
    return;
  }
  chatMessages.value.push({ role: 'user', content: text });
  chatInput.value = '';
  chatError.value = '';
  isChatSending.value = true;
  void scrollChatToBottom();
  try {
    const recent = chatMessages.value.slice(-MAX_CHAT_MESSAGES);
    while (recent.length && recent[0]?.role !== 'user') recent.shift();
    const payload: IVoiceLabLlmChatRequest = {
      messages: recent,
      llm: {
        provider: form.value.llm.provider,
        url: form.value.llm.url,
        model: form.value.llm.model,
        apiKey: formApiKey(),
        systemPrompt: form.value.llm.systemPrompt,
        temperature: form.value.llm.temperature,
        toolsEnabled: false,
        topP: form.value.llm.topP,
        maxTokens: form.value.llm.maxTokens,
        numCtx: form.value.llm.numCtx,
        keepAlive: form.value.llm.keepAlive,
        extraHeaders: form.value.llm.extraHeaders,
        extraBody: form.value.llm.extraBody,
      },
    };
    const response = await api.post<IVoiceLabLlmChatResponse>('/voice/lab/llm/chat', {
      body: JSON.stringify(payload),
    });
    const content = typeof response.content === 'string' ? response.content : '';
    if (!content.trim()) {
      chatMessages.value.pop();
      chatInput.value = text;
      chatError.value = t('voice.pages.llm.chatEmptyReply');
      return;
    }
    chatMessages.value.push({ role: 'assistant', content });
  } catch (error) {
    chatMessages.value.pop();
    chatInput.value = text;
    const message = error instanceof Error && error.message.trim() ? error.message.trim() : '';
    chatError.value = message || t('voice.pages.llm.chatError');
  } finally {
    isChatSending.value = false;
    void scrollChatToBottom();
  }
};

const loadModels = async (): Promise<void> => {
  if (!isLlmConnectionReady.value) {
    resetModelsState();
    return;
  }
  if (extraHeadersError.value) {
    isLoadingModels.value = false;
    connectionState.value = 'idle';
    return;
  }
  const seq = ++modelsRequestSeq;
  isLoadingModels.value = true;
  connectionState.value = 'loading';
  try {
    const response = await api.post<IVoiceLabLlmModelsResponse>('/voice/lab/llm/models', {
      body: JSON.stringify({
        provider: form.value.llm.provider,
        url: form.value.llm.url,
        model: form.value.llm.model,
        apiKey: formApiKey(),
        extraHeaders: form.value.llm.extraHeaders,
      }),
    });
    if (seq !== modelsRequestSeq) return;
    const normalizeModels = (raw: unknown): string[] => {
      if (!Array.isArray(raw)) return [];
      const seen = new Set<string>();
      const items: string[] = [];
      for (const item of raw) {
        if (typeof item !== 'string') continue;
        const trimmed = item.trim();
        if (!trimmed || seen.has(trimmed)) continue;
        seen.add(trimmed);
        items.push(trimmed);
      }
      return items;
    };
    serverModels.value = normalizeModels(response.models);
    loadedInMemory.value = normalizeModels(response.loaded);
    connectionState.value = 'ok';
    const available = availableLlmModels.value;
    const current = form.value.llm.model.trim();
    if (current && !available.includes(current)) {
      form.value.llm.model = '';
    }
    if (!form.value.llm.model.trim() && available.length === 1) {
      form.value.llm.model = available[0] ?? '';
    }
  } catch {
    if (seq !== modelsRequestSeq) return;
    serverModels.value = [];
    loadedInMemory.value = [];
    connectionState.value = 'error';
  } finally {
    if (seq === modelsRequestSeq) isLoadingModels.value = false;
  }
};

watch(
  () => isLoading.value,
  (loading) => {
    if (loading) return;
    if (loadError.value || !form.value.llm.url.trim()) {
      lastAutoLoadKey = '';
      lastApiKeyStateKey = '';
      isSettingsReady = true;
      return;
    }
    lastAutoLoadKey = modelsLoadKey(form.value.llm.provider, form.value.llm.url);
    lastApiKeyStateKey = llmApiKeyStateKey();
    isSettingsReady = true;
    if (!isLlmConnectionReady.value) {
      resetModelsState();
      return;
    }
    void loadModels();
  },
  { immediate: true }
);

watch(
  () => [form.value.llm.provider, form.value.llm.url] as const,
  ([provider, url]) => {
    if (!isSettingsReady || isLoading.value) return;
    const key = modelsLoadKey(provider, url);
    if (key === lastAutoLoadKey) return;
    lastAutoLoadKey = key;
    lastApiKeyStateKey = llmApiKeyStateKey();
    resetModelsState();
    if (!isLlmConnectionReady.value) return;
    scheduleModelsLoad();
  }
);

watch(
  () => [form.value.llm.apiKey, clearFlags.value.llm, showApiKey.value] as const,
  () => {
    if (!isSettingsReady || isLoading.value) return;
    if (form.value.llm.provider !== 'openai') return;
    const key = llmApiKeyStateKey();
    if (key === lastApiKeyStateKey) return;
    lastApiKeyStateKey = key;
    if (!isLlmConnectionReady.value) {
      resetModelsState();
      return;
    }
    scheduleModelsLoad();
  }
);

onBeforeUnmount(() => {
  isUnmounted = true;
  isRecognizing.value = false;
  chatSelectionAtStart = null;
  disposeClipRecorder();
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  modelsRequestSeq += 1;
});
</script>
