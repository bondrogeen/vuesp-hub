<template>
  <div>
    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VCard variant="glass" padding="lg">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.settings.ttsSection') }}</h2>
          <div class="flex items-center gap-2">
            <VButton v-if="form.tts.provider !== 'openai'" type="icon" color="blue" :title="t('voice.pages.models.addModel')" :aria-label="t('voice.pages.models.addModel')" @click="onAddModel">
              <VIcon name="add" class="size-4" />
            </VButton>
            <VButton type="icon" color="blue" :loading="isSaving" :disabled="isSaving || !canSave" :title="saveButtonTitle" :aria-label="saveButtonTitle" @click="onSave">
              <VIcon v-if="!isSaving" name="save" class="size-4" />
            </VButton>
          </div>
        </div>

        <div class="mt-4 flex flex-col gap-4">
          <div class="grid grid-cols-3 gap-4">
            <VSelect class="w-full" :model-value="providerLabel" :items="providerOptions" :label="t('voice.settings.provider')" hide-message @change="onProviderChange" />
          </div>
          
          <div v-if="form.tts.provider !== 'openai'" class="grid md:grid-cols-3 items-start gap-3 md:flex-row md:gap-3.5">
            <VSelect
              class="w-full"
              :model-value="ttsModelSelectLabel"
              :items="ttsModelSelectOptions"
              :label="t('voice.settings.model')"
              :disabled="isTtsModelPickerDisabled"
              hide-message
              @change="onTtsModelSelect"
            />

            <VSelect
              class="w-full min-w-0 md:w-75"
              :model-value="voiceLabel"
              :items="voiceOptions"
              :label="t('voice.settings.voice')"
              :disabled="isVoiceSelectDisabled"
              hide-message
              @change="onVoiceChange"
            />
          </div>
          <template v-else>
            <div v-if="showProviderUrl || showApiKey" class="flex flex-col gap-3 md:flex-row md:items-start md:gap-3.5">
              <VTextField v-if="showProviderUrl" v-model="form.tts.url" class="min-w-0 md:flex-1" :label="t('voice.settings.url')" hide-message />
              <VTextField
                v-if="showApiKey"
                class="min-w-0 md:flex-1"
                :model-value="form.tts.apiKey"
                type="password"
                autocomplete="off"
                :label="t('voice.settings.apiKey')"
                :placeholder="clearFlags.tts ? t('voice.settings.apiKeyWillClear') : hasSavedApiKey ? t('voice.settings.apiKeySaved') : t('voice.settings.apiKeyPlaceholder')"
                hide-message
                @update:model-value="onApiKeyInput('tts', $event)"
              />
            </div>
            <div class="flex flex-col items-start gap-3 md:flex-row md:gap-3.5">
              <VSelect
                class="w-full min-w-0 md:w-[200px]"
                :model-value="ttsModelSelectLabel"
                :items="ttsModelSelectOptions"
                :label="t('voice.settings.model')"
                :disabled="isTtsModelPickerDisabled"
                hide-message
                @change="onTtsModelSelect"
              />
              <VSelect
                class="w-full min-w-0 md:w-[200px]"
                :model-value="voiceLabel"
                :items="voiceOptions"
                :label="t('voice.settings.voice')"
                :disabled="isVoiceSelectDisabled"
                hide-message
                @change="onVoiceChange"
              />
            </div>
          </template>
          <VoiceConnectionBar
            v-if="form.tts.provider === 'openai'"
            section="tts"
            :is-ready="isTtsConnectionReady"
            :state="connectionState"
            :models-count="serverModels.length"
            @check="onCheckConnection"
          />
          <p v-if="ttsModelHint" class="text-xs text-amber-600 dark:text-amber-300" role="status">
            {{ ttsModelHint }}
          </p>
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">
          {{ t('voice.pages.tts.checkTitle') }}
        </h2>

        <div class="mt-4 flex flex-col gap-4">
          <VTextarea v-model="ttsText" :label="t('voice.pages.tts.textLabel')" :placeholder="t('voice.pages.tts.textPlaceholder')" :rows="3" :maxlength="4000" hide-message />
          <div class="flex flex-wrap items-center gap-3">
            <VButton color="blue" :loading="isSpeaking" :disabled="isSpeaking || !ttsText.trim()" @click="speak">
              <VIcon name="speaker" class="size-4" />
              {{ isSpeaking ? t('voice.pages.tts.speaking') : t('voice.pages.tts.speak') }}
            </VButton>
          </div>

          <VAlert v-if="ttsError" variant="error" :title="ttsError" />

          <audio ref="ttsAudio" :src="audioUrl || undefined" class="hidden" />
        </div>
      </VCard>
    </div>

    <VoiceModelInstallDialog v-if="isModelInstallOpen" kind="tts" @started="isModelInstallOpen = false" @close="isModelInstallOpen = false" />
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VSelect, VTextarea, VTextField, VIcon } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';

import VoiceConnectionBar from '@/components/voice/VoiceConnectionBar.vue';
import VoiceModelInstallDialog from '@/components/voice/VoiceModelInstallDialog.vue';
import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { useModelProgressStore } from '@/stores/ModelProgressStore';
import { api } from '@/utils/helpers.ts';
import { requestVoiceLabTts } from '@/utils/voiceLab.ts';
import { findInstalledVoiceModel, parsePiperVoiceModelId } from '@/utils/voiceModels.ts';
import {
  VOICE_SAVE_BLOCK_REASON_KEYS,
  checkVoiceSaveAvailability,
  voiceProviderLabel,
  voiceProviderOptions,
  isLocalProviderUrl,
  resolveProviderUrl,
  VOICE_TTS_KNOWN_URLS,
  VOICE_TTS_PROVIDER_DEFAULTS,
  type TVoiceConnectionState,
} from '@/utils/voiceSettings.ts';
import type { IVoiceLabTtsModelsRequest, IVoiceLabTtsModelsResponse, IVoiceSelectOption } from '@/types/voice.ts';
import type { IVoiceModelsOverviewResponse } from '@/types/voiceModels.ts';
import type { TVoiceTtsProvider } from '@root/shared/voiceSettings.ts';
import { VOICE_MODEL_CATALOG } from '@root/shared/voiceModels.ts';
import type { IVoiceModelInstalled, TVoiceModelEngine } from '@root/shared/voiceModels.ts';

type TVoiceGender = 'male' | 'female';

interface IInstalledPiperVoice {
  value: string;
  voice: string;
  modelId: string;
  label: string;
}

const TTS_PROVIDERS: readonly TVoiceTtsProvider[] = ['sherpa', 'openai', 'gigaedge'];
// OpenAI /models не возвращает голоса TTS — используем документированный список OpenAI TTS API
// и показываем его только после успешной проверки подключения и выбора модели.
const TTS_OPENAI_VOICES: readonly string[] = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'fable', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];
const GIGAEDGE_VOICE_GENDERS: Record<string, TVoiceGender> = {
  'ru-giga-f01': 'female',
  'ru-giga-m01': 'male',
};
const PIPER_VOICE_GENDERS: Record<string, TVoiceGender> = {
  dmitri: 'male',
  irina: 'female',
  denis: 'male',
  ruslan: 'male',
};
const TTS_MODEL_PRIORITY_KEYWORDS = ['tts', 'speech', 'audio', 'voice'] as const;
const MODEL_AUTOLOAD_DEBOUNCE_MS = 500;
const INSTALLED_MODELS_REFRESH_THROTTLE_MS = 1_000;
const TTS_SHERPA_ENGINES: readonly TVoiceModelEngine[] = ['piper'];
const TTS_GIGAEDGE_ENGINES: readonly TVoiceModelEngine[] = ['gigaedge'];
const TTS_OPENAI_ENGINES: readonly TVoiceModelEngine[] = [];

const { t } = useI18n();
const toast = useToast();
const progressStore = useModelProgressStore();

const { form, savedSettings, isLoading, loadError, isSaving, clearFlags, savedProviders, save, onApiKeyInput } = useVoiceSettingsPage();

const ttsText = ref(t('voice.pages.tts.defaultText'));
const isSpeaking = ref(false);
const ttsError = ref('');
const audioUrl = ref('');
const ttsAudio = useTemplateRef<HTMLAudioElement>('ttsAudio');
const isModelInstallOpen = ref(false);
const installedModels = ref<IVoiceModelInstalled[]>([]);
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
    installedModels.value = response.installed;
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

const installedGigaEdgeModel = computed<IVoiceModelInstalled | undefined>(() => installedModels.value.find((item) => item.kind === 'tts' && item.engine === 'gigaedge'));
const hasInstalledGigaEdge = computed(() => Boolean(installedGigaEdgeModel.value));
const gigaEdgeVoices = computed<string[]>(() => {
  const installedVoices = installedGigaEdgeModel.value?.voices ?? [];
  if (installedVoices.length > 0) return [...installedVoices];
  const catalogEntry = VOICE_MODEL_CATALOG.find((entry) => entry.kind === 'tts' && entry.engine === 'gigaedge');
  return catalogEntry?.voices ? [...catalogEntry.voices] : [];
});
const providerOptions = computed<IVoiceSelectOption[]>(() => {
  const providers = TTS_PROVIDERS.filter((value) => value !== 'gigaedge' || hasInstalledGigaEdge.value || form.value.tts.provider === 'gigaedge');
  return voiceProviderOptions('tts', providers, t);
});
const providerLabel = computed(() => voiceProviderLabel('tts', form.value.tts.provider, t));
const ttsAllowedEngines = computed<readonly TVoiceModelEngine[]>(() => {
  const provider = form.value.tts.provider;
  if (provider === 'sherpa') return TTS_SHERPA_ENGINES;
  if (provider === 'gigaedge') return TTS_GIGAEDGE_ENGINES;
  return TTS_OPENAI_ENGINES;
});
const installedPiperVoices = computed<IInstalledPiperVoice[]>(() => {
  const seen = new Set<string>();
  const items: IInstalledPiperVoice[] = [];
  for (const model of installedModels.value) {
    if (model.kind !== 'tts' || model.engine !== 'piper') continue;
    const modelId = model.modelId || model.id;
    if (!modelId) continue;
    const voice = parsePiperVoiceModelId(modelId);
    const value = voice ?? modelId;
    if (seen.has(value)) continue;
    seen.add(value);
    const gender = voice ? PIPER_VOICE_GENDERS[voice] : undefined;
    const label = gender
      ? t('voice.pages.tts.voiceOption', {
          voice: voice ?? value,
          gender: t(`voice.pages.tts.voiceGenders.${gender}`),
        })
      : model.name || modelId;
    items.push({
      value,
      voice: voice ?? modelId,
      modelId,
      label,
    });
  }
  return items;
});
const hasInstalledPiperModels = computed(() => installedPiperVoices.value.length > 0);
const isTtsModelMissing = computed(() => {
  const { provider, model } = form.value.tts;
  if (provider === 'sherpa') {
    return hasLoadedInstalledModels.value && !findInstalledVoiceModel(installedModels.value, 'tts', model);
  }
  if (provider === 'gigaedge') {
    return hasLoadedInstalledModels.value && !hasInstalledGigaEdge.value;
  }
  return false;
});
const ttsModelHint = computed<string>(() => {
  const provider = form.value.tts.provider;
  if (provider === 'openai') {
    if (connectionState.value !== 'ok') return '';
    if (serverModels.value.length === 0) return t('voice.pages.tts.noServerModels');
    if (!form.value.tts.model.trim()) return t('voice.pages.tts.chooseModelFromServer');
    return '';
  }
  if (!hasLoadedInstalledModels.value) return '';
  if (provider === 'gigaedge') {
    if (installedModelsError.value && !installedModels.value.length) {
      return t('voice.pages.models.loadFailed');
    }
    return hasInstalledGigaEdge.value ? '' : t('voice.pages.tts.gigaedgeNotInstalled');
  }
  if (provider !== 'sherpa') return '';
  if (installedModelsError.value && !installedModels.value.length) {
    return t('voice.pages.models.loadFailed');
  }
  if (!hasInstalledPiperModels.value) return t('voice.pages.tts.noInstalledModels');
  if (isTtsModelMissing.value) return t('voice.pages.tts.modelNotInstalled');
  return '';
});
const ttsPickerModelValue = computed(() => (isTtsModelMissing.value ? '' : form.value.tts.model));
const ttsModelSelectOptions = computed<IVoiceSelectOption[]>(() => {
  if (form.value.tts.provider === 'openai') {
    return serverModels.value.map((model) => ({ name: model, value: model }));
  }
  const allowedEngines = ttsAllowedEngines.value;
  const installed = installedModels.value.filter((model) => model.kind === 'tts' && allowedEngines.includes(model.engine));
  const sorted = [...installed].sort((left, right) => Number(Boolean(right.base)) - Number(Boolean(left.base)));
  return sorted.map((model) => ({
    name: model.name || model.modelId,
    value: model.modelId || model.id,
  }));
});
const ttsModelSelectLabel = computed<string>(() => {
  const current = ttsPickerModelValue.value;
  const match = ttsModelSelectOptions.value.find((item) => item.value === current);
  return match?.name ?? current;
});
const showProviderUrl = computed(() => form.value.tts.provider === 'openai');
const showApiKey = computed(() => form.value.tts.provider === 'openai' && !isLocalProviderUrl(form.value.tts.url));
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
  if (!form.value.tts.hasApiKey) return false;
  if (clearFlags.value.tts) return false;
  if (form.value.tts.provider !== 'openai' || savedProviders.value.tts !== 'openai') return false;
  const currentOrigin = safeUrlOrigin(form.value.tts.url);
  const savedOrigin = safeUrlOrigin(savedSettings.value?.tts.url ?? '');
  return Boolean(currentOrigin) && currentOrigin === savedOrigin;
});
const isTtsConnectionReady = computed<boolean>(() => {
  const tts = form.value.tts;
  const url = tts.url.trim();
  if (!url) return false;
  if (tts.provider !== 'openai') return true;
  if (isLocalProviderUrl(url)) return true;
  const hasEnteredKey = !clearFlags.value.tts && tts.apiKey.trim().length > 0;
  return hasEnteredKey || hasSavedApiKey.value;
});
const isSelectedLocalModelInstalled = computed<boolean>(() => {
  const provider = form.value.tts.provider;
  if (provider === 'gigaedge') return hasInstalledGigaEdge.value;
  if (provider === 'sherpa') {
    return Boolean(findInstalledVoiceModel(installedModels.value, 'tts', form.value.tts.model));
  }
  return false;
});
const isOpenAiVoiceReady = computed<boolean>(() => {
  const model = form.value.tts.model.trim();
  return form.value.tts.provider === 'openai' && isTtsConnectionReady.value && connectionState.value === 'ok' && Boolean(model) && serverModels.value.includes(model);
});
const isGigaEdgeVoiceReady = computed<boolean>(
  () => form.value.tts.provider === 'gigaedge' && hasInstalledGigaEdge.value && Boolean(form.value.tts.model.trim()) && isSelectedLocalModelInstalled.value && gigaEdgeVoices.value.length > 0
);
const isSherpaVoiceReady = computed<boolean>(
  () => form.value.tts.provider === 'sherpa' && hasInstalledPiperModels.value && Boolean(form.value.tts.model.trim()) && isSelectedLocalModelInstalled.value
);
const voiceOptions = computed<IVoiceSelectOption[]>(() => {
  const provider = form.value.tts.provider;
  if (provider === 'sherpa') {
    if (!isSherpaVoiceReady.value) return [];
    return installedPiperVoices.value.map((option) => ({
      value: option.value,
      name: option.label,
    }));
  }
  if (provider === 'gigaedge') {
    if (!isGigaEdgeVoiceReady.value) return [];
    return gigaEdgeVoices.value.map((voice) => {
      const gender = GIGAEDGE_VOICE_GENDERS[voice];
      return {
        value: voice,
        name: gender
          ? t('voice.pages.tts.voiceOption', {
              voice,
              gender: t(`voice.pages.tts.voiceGenders.${gender}`),
            })
          : voice,
      };
    });
  }
  if (provider === 'openai') {
    if (!isOpenAiVoiceReady.value) return [];
    return TTS_OPENAI_VOICES.map((voice) => ({ value: voice, name: voice }));
  }
  return [];
});
const isVoiceSelectDisabled = computed<boolean>(() => voiceOptions.value.length === 0);
const ttsAvailableVoiceValues = computed<string[]>(() => voiceOptions.value.map((item) => item.value));
const voiceLabel = computed(() => voiceOptions.value.find((item) => item.value === form.value.tts.voice)?.name ?? '');
const saveAvailability = computed(() =>
  checkVoiceSaveAvailability({
    isLocal: form.value.tts.provider !== 'openai',
    model: form.value.tts.model,
    isLocalModelInstalled: isSelectedLocalModelInstalled.value,
    isConnectionReady: isTtsConnectionReady.value,
    connectionState: connectionState.value,
    availableModels: serverModels.value,
    voice: form.value.tts.voice,
    availableVoices: ttsAvailableVoiceValues.value,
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
const isTtsModelPickerDisabled = computed<boolean>(() => form.value.tts.provider === 'openai' && (!isTtsConnectionReady.value || isLoadingModels.value));

const revokeAudio = (): void => {
  if (audioUrl.value) {
    URL.revokeObjectURL(audioUrl.value);
    audioUrl.value = '';
  }
};

const isTtsProvider = (value: string): value is TVoiceTtsProvider => value === 'sherpa' || value === 'openai' || value === 'gigaedge';

const ttsModelsEndpointKey = (provider: TVoiceTtsProvider, url: string): string => (provider === 'openai' ? `${provider}|${url.trim().replace(/\/+$/, '').toLowerCase()}` : provider);

const ttsApiKeyStateKey = (): string => {
  if (form.value.tts.provider !== 'openai' || !showApiKey.value) return '';
  if (clearFlags.value.tts) return 'clear';
  return form.value.tts.apiKey.trim();
};

const ttsModelsApiKey = (): string | null | undefined => {
  if (!showApiKey.value) return undefined;
  if (clearFlags.value.tts) return null;
  const trimmed = form.value.tts.apiKey.trim();
  return trimmed ? trimmed : undefined;
};

const resetTtsModelsState = (): void => {
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  modelsRequestSeq += 1;
  serverModels.value = [];
  isLoadingModels.value = false;
  connectionState.value = 'idle';
  if (form.value.tts.provider === 'openai') form.value.tts.voice = '';
};

const normalizeTtsServerModels = (raw: unknown): string[] => {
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

const filterRelevantTtsModels = (models: readonly string[]): string[] => {
  const relevant = models.filter((model) => TTS_MODEL_PRIORITY_KEYWORDS.some((keyword) => model.toLowerCase().includes(keyword)));
  return relevant.length > 0 ? relevant : [...models];
};

const loadTtsModels = async (): Promise<void> => {
  if (form.value.tts.provider !== 'openai') {
    resetTtsModelsState();
    return;
  }
  if (!isTtsConnectionReady.value) {
    resetTtsModelsState();
    return;
  }
  const url = form.value.tts.url.trim();
  const seq = ++modelsRequestSeq;
  isLoadingModels.value = true;
  connectionState.value = 'loading';
  try {
    const apiKey = ttsModelsApiKey();
    const payload: IVoiceLabTtsModelsRequest = {
      provider: 'openai',
      url,
      ...(apiKey !== undefined ? { apiKey } : {}),
    };
    const response = await api.post<IVoiceLabTtsModelsResponse>('/voice/lab/tts/models', {
      body: JSON.stringify(payload),
    });
    if (seq !== modelsRequestSeq) return;
    const models = filterRelevantTtsModels(normalizeTtsServerModels(response.models));
    serverModels.value = models;
    connectionState.value = 'ok';
    const current = form.value.tts.model.trim();
    if (current && !models.includes(current)) {
      form.value.tts.model = '';
      form.value.tts.voice = '';
    }
    if (!form.value.tts.model.trim() && models.length === 1) {
      form.value.tts.model = models[0] ?? '';
      form.value.tts.voice = '';
    }
  } catch {
    if (seq !== modelsRequestSeq) return;
    serverModels.value = [];
    connectionState.value = 'error';
    form.value.tts.voice = '';
  } finally {
    if (seq === modelsRequestSeq) isLoadingModels.value = false;
  }
};

const scheduleTtsModelsLoad = (delay = MODEL_AUTOLOAD_DEBOUNCE_MS): void => {
  if (!isTtsConnectionReady.value) {
    resetTtsModelsState();
    return;
  }
  if (modelsLoadTimer !== null) clearTimeout(modelsLoadTimer);
  modelsRequestSeq += 1;
  isLoadingModels.value = true;
  connectionState.value = 'loading';
  modelsLoadTimer = setTimeout(() => {
    modelsLoadTimer = null;
    if (!isTtsConnectionReady.value) {
      resetTtsModelsState();
      return;
    }
    void loadTtsModels();
  }, delay);
};

const onCheckConnection = (): void => {
  if (form.value.tts.provider !== 'openai') return;
  if (!isTtsConnectionReady.value || isLoadingModels.value) return;
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  void loadTtsModels();
};

const onProviderChange = (item: IVoiceSelectOption): void => {
  if (!isTtsProvider(item.value)) return;
  const provider = item.value;
  if (provider === 'gigaedge' && !hasInstalledGigaEdge.value) {
    toast.error(t('voice.pages.tts.gigaedgeNotInstalled'));
    return;
  }
  const defaults = VOICE_TTS_PROVIDER_DEFAULTS[provider];
  const previousProvider = form.value.tts.provider;
  const currentModelId = form.value.tts.model;
  form.value.tts.provider = provider;
  form.value.tts.url = resolveProviderUrl(form.value.tts.url, defaults.url, VOICE_TTS_KNOWN_URLS);
  form.value.tts.sampleRate = defaults.sampleRate;
  form.value.tts.output = 'hub';
  if (provider === 'sherpa') {
    const preferred =
      installedPiperVoices.value.find((option) => option.modelId === currentModelId) ?? installedPiperVoices.value.find((option) => option.modelId === defaults.model) ?? installedPiperVoices.value[0];
    form.value.tts.model = preferred?.modelId ?? '';
    form.value.tts.voice = preferred?.voice ?? '';
    return;
  }
  if (provider === 'openai') {
    form.value.tts.model = previousProvider === 'openai' ? currentModelId : '';
    form.value.tts.voice = '';
    resetTtsModelsState();
  } else {
    form.value.tts.model = defaults.model;
    form.value.tts.voice = gigaEdgeVoices.value[0] ?? '';
  }
};

const onTtsModelSelect = (item: IVoiceSelectOption): void => {
  const installed = installedModels.value.find((model) => (model.modelId || model.id) === item.value && model.kind === 'tts');
  const provider = form.value.tts.provider;
  if (provider === 'openai') {
    form.value.tts.model = item.value;
    form.value.tts.voice = '';
    return;
  }
  if (provider === 'gigaedge') {
    if (installed && installed.engine !== 'gigaedge') return;
    form.value.tts.model = installed?.modelId || item.value;
    const voices = installed?.voices?.length ? installed.voices : gigaEdgeVoices.value;
    if (!voices.includes(form.value.tts.voice)) form.value.tts.voice = voices[0] ?? '';
    return;
  }
  if (installed && installed.engine !== 'piper') return;
  const defaults = VOICE_TTS_PROVIDER_DEFAULTS.sherpa;
  const modelId = installed?.modelId || item.value;
  const voice = parsePiperVoiceModelId(modelId) ?? parsePiperVoiceModelId(item.value);
  form.value.tts.model = modelId;
  if (voice) form.value.tts.voice = voice;
  else if (!form.value.tts.voice.trim()) form.value.tts.voice = defaults.voice;
};

const onVoiceChange = (item: IVoiceSelectOption): void => {
  const voice = item.value;
  if (form.value.tts.provider === 'sherpa') {
    const installed = installedPiperVoices.value.find((option) => option.value === voice);
    if (!installed) return;
    form.value.tts.voice = installed.voice;
    form.value.tts.model = installed.modelId;
    return;
  }
  form.value.tts.voice = voice;
  if (form.value.tts.provider === 'gigaedge') {
    form.value.tts.model = 'gigaedge-ru';
  }
};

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

const isLocalModelInstalled = async (kind: 'tts' | 'asr', provider: string, model: string): Promise<boolean> => {
  if (provider === 'gigaedge') {
    if (!hasLoadedInstalledModels.value) await loadInstalledModels();
    return hasInstalledGigaEdge.value;
  }
  if (provider !== 'sherpa') return true;
  if (!hasLoadedInstalledModels.value) await loadInstalledModels();
  return Boolean(findInstalledVoiceModel(installedModels.value, kind, model));
};

const speak = async (): Promise<void> => {
  const text = ttsText.value.trim();
  if (!text || isSpeaking.value) return;
  if (form.value.tts.provider === 'openai' && !form.value.tts.model.trim()) {
    toast.error(t('voice.pages.tts.chooseModelFromServer'));
    return;
  }
  if (!ttsAvailableVoiceValues.value.includes(form.value.tts.voice.trim())) {
    if (form.value.tts.provider !== 'openai') await loadInstalledModels();
    if (!ttsAvailableVoiceValues.value.includes(form.value.tts.voice.trim())) {
      toast.error(t('voice.settings.saveBlockedVoice'));
      return;
    }
  }
  if (!(await isLocalModelInstalled('tts', form.value.tts.provider, form.value.tts.model))) {
    await loadInstalledModels();
    if (!(await isLocalModelInstalled('tts', form.value.tts.provider, form.value.tts.model))) {
      toast.error(t('voice.pages.tts.modelNotInstalled'));
      return;
    }
  }
  isSpeaking.value = true;
  ttsError.value = '';
  revokeAudio();
  try {
    const apiKey = showApiKey.value ? form.value.tts.apiKey.trim() : '';
    const result = await requestVoiceLabTts({
      text,
      provider: form.value.tts.provider,
      ...(showProviderUrl.value ? { url: form.value.tts.url } : {}),
      model: form.value.tts.model,
      voice: form.value.tts.voice,
      sampleRate: form.value.tts.sampleRate,
      ...(apiKey ? { apiKey } : {}),
    });
    audioUrl.value = URL.createObjectURL(result.blob);
    await nextTick();
    const player = ttsAudio.value;
    if (player) {
      player.load();
      void player.play().catch(() => undefined);
    }
  } catch (error) {
    ttsError.value = error instanceof Error && error.message ? error.message : t('voice.pages.tts.errorFallback');
  } finally {
    isSpeaking.value = false;
  }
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
    const provider = form.value.tts.provider;
    form.value.tts.sampleRate = VOICE_TTS_PROVIDER_DEFAULTS[provider].sampleRate;
    form.value.tts.output = 'hub';
    const url = form.value.tts.url.trim();
    lastAutoLoadKey = ttsModelsEndpointKey(provider, url);
    lastApiKeyStateKey = ttsApiKeyStateKey();
    isSettingsReady = true;
    if (provider !== 'openai' || !isTtsConnectionReady.value) {
      resetTtsModelsState();
      return;
    }
    void loadTtsModels();
  },
  { immediate: true }
);

watch(
  () => [form.value.tts.provider, form.value.tts.url] as const,
  ([provider, url]) => {
    if (!isSettingsReady || isLoading.value) return;
    const key = ttsModelsEndpointKey(provider, url);
    if (key === lastAutoLoadKey) return;
    lastAutoLoadKey = key;
    lastApiKeyStateKey = ttsApiKeyStateKey();
    resetTtsModelsState();
    if (provider === 'openai') form.value.tts.voice = '';
    if (provider !== 'openai' || !url.trim()) return;
    if (!isTtsConnectionReady.value) return;
    scheduleTtsModelsLoad();
  }
);

watch(
  () => [form.value.tts.apiKey, clearFlags.value.tts, showApiKey.value] as const,
  () => {
    if (!isSettingsReady || isLoading.value) return;
    if (form.value.tts.provider !== 'openai') return;
    const key = ttsApiKeyStateKey();
    if (key === lastApiKeyStateKey) return;
    lastApiKeyStateKey = key;
    form.value.tts.voice = '';
    if (!isTtsConnectionReady.value) {
      resetTtsModelsState();
      return;
    }
    if (!showApiKey.value) return;
    scheduleTtsModelsLoad();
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
  revokeAudio();
  if (modelsLoadTimer !== null) {
    clearTimeout(modelsLoadTimer);
    modelsLoadTimer = null;
  }
  modelsRequestSeq += 1;
});
</script>
