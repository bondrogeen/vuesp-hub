<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6">
      <h1>{{ t('voice.pages.llm.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.llm.subtitle') }}</p>
    </div>

    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VAlert v-if="actionError" variant="error" :title="actionError" />
      <VAlert v-if="savedMessage" variant="success" :title="savedMessage" />

      <VCard variant="glass" padding="lg">
        <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.settings.llmSection') }}</h2>
        <p class="mt-2 text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.llm.saveHint') }}</p>

        <div class="mt-4">
          <p class="text-xs font-medium text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.llm.presetsLabel') }}</p>
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <VButton
              v-for="preset in LLM_PRESETS"
              :key="preset.key"
              size="sm"
              variant="outline"
              color="gray"
              @click="applyPreset(preset)"
            >
              {{ t(preset.labelKey) }}
            </VButton>
          </div>
          <p class="mt-2 text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.llm.externalHint') }}</p>
          <p v-if="form.llm.provider === 'openai'" class="mt-2 text-xs text-gray-dark-30 dark:text-gray-light-10">
            {{ t('voice.pages.llm.openaiUrlHint') }}
          </p>
        </div>

        <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <VSelect
            :model-value="providerLabel"
            :items="providerOptions"
            :label="t('voice.settings.provider')"
            hide-message
            @change="onProviderChange"
          />
          <VTextField
            v-model="form.llm.url"
            :label="t('voice.settings.url')"
            :placeholder="urlPlaceholder"
            hide-message
          />

          <VTextField v-model="form.llm.model" :label="t('voice.settings.model')" hide-message />

          <VTextField
            :model-value="form.llm.temperature"
            :label="t('voice.settings.temperature')"
            type="number"
            hide-message
            @update:model-value="onTemperatureInput"
          />
          <VTextField
            :model-value="form.llm.topP"
            :label="t('voice.pages.llm.topP')"
            type="number"
            hide-message
            @update:model-value="onTopPInput"
          />
          <VTextField
            :model-value="form.llm.maxTokens"
            :label="t('voice.pages.llm.maxTokens')"
            type="number"
            hide-message
            @update:model-value="onMaxTokensInput"
          />
          <template v-if="form.llm.provider === 'ollama'">
            <VTextField
              :model-value="form.llm.numCtx"
              :label="t('voice.pages.llm.numCtx')"
              type="number"
              hide-message
              @update:model-value="onNumCtxInput"
            />
            <VTextField
              v-model="form.llm.keepAlive"
              :label="t('voice.pages.llm.keepAlive')"
              hide-message
            />
          </template>
        </div>

        <div class="mt-3">
          <VButton
            variant="outline"
            color="gray"
            :loading="isLoadingModels"
            :disabled="isLoadingModels || isSaving"
            @click="loadModels"
          >
            <VIcon name="refresh" class="mr-1 size-4" />
            {{ isLoadingModels ? t('voice.pages.llm.loadingModels') : t('voice.pages.llm.loadModels') }}
          </VButton>
        </div>

        <VoiceHintButtons
          class="mt-4"
          :label="t('voice.settings.modelSuggestions')"
          :items="models"
          @select="form.llm.model = $event"
        />
        <VoiceHintButtons
          v-if="loadedModels.length"
          class="mt-2"
          :label="t('voice.pages.llm.loadedModels')"
          :items="loadedModels"
          @select="form.llm.model = $event"
        />
        <p v-else-if="modelsLoaded" class="mt-2 text-xs text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.pages.llm.noModels') }}
        </p>
        <VAlert v-if="modelsError" variant="error" :title="modelsError" class="mt-4" />

        <VoiceApiKeyField
          v-if="showApiKey"
          class="mt-4"
          :model-value="form.llm.apiKey"
          :label="t('voice.settings.apiKey')"
          :placeholder="hasSavedApiKey ? t('voice.settings.apiKeySaved') : t('voice.settings.apiKeyPlaceholder')"
          :has-api-key="hasSavedApiKey"
          :is-clearing="clearFlags.llm"
          @update:model-value="onApiKeyInput('llm', $event)"
          @request-clear="requestClearApiKey('llm')"
        />

        <VTextarea
          v-model="form.llm.systemPrompt"
          class="mt-4"
          :label="t('voice.settings.systemPrompt')"
          :rows="5"
          hide-message
        />

        <div class="mt-4 flex items-center gap-2">
          <VCheckbox :model-value="form.llm.toolsEnabled" @update:model-value="form.llm.toolsEnabled = $event" />
          <span class="text-sm text-gray-dark-40 dark:text-white">{{ t('voice.settings.toolsEnabled') }}</span>
        </div>

        <section class="mt-4 flex flex-col gap-4">
          <h3 class="text-base font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.llm.advanced') }}</h3>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div class="flex flex-col gap-2">
              <VTextarea
                v-model="form.llm.extraHeaders"
                :label="t('voice.pages.llm.extraHeaders')"
                :placeholder="t('voice.pages.llm.extraHeadersHint')"
                :rows="3"
                :error="extraHeadersError || undefined"
                mono
                hide-message
              />
              <p v-if="extraHeadersError" class="text-xs text-red-600 dark:text-red-400">{{ extraHeadersError }}</p>
            </div>
            <div class="flex flex-col gap-2">
              <VTextarea
                v-model="form.llm.extraBody"
                :label="t('voice.pages.llm.extraBody')"
                :placeholder="t('voice.pages.llm.extraBodyHint')"
                :rows="3"
                :error="extraBodyError || undefined"
                mono
                hide-message
              />
              <p v-if="extraBodyError" class="text-xs text-red-600 dark:text-red-400">{{ extraBodyError }}</p>
            </div>
          </div>
        </section>

        <div class="mt-4 flex flex-wrap items-center gap-4">
          <VButton color="blue" :loading="isSaving" :disabled="isSaving || isTesting" @click="onSave">
            {{ isSaving ? t('voice.settings.saving') : t('voice.settings.save') }}
          </VButton>
          <VButton variant="outline" color="gray" :loading="isTesting" :disabled="isSaving || isTesting" @click="testConnection">
            {{ isTesting ? t('voice.pages.llm.testing') : t('voice.pages.llm.test') }}
          </VButton>
        </div>

        <VAlert v-if="testError" variant="error" :title="testError" class="mt-4" />

        <VCard v-if="llmHealth" variant="outline" padding="lg" class="mt-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-sm font-medium text-gray-dark-40 dark:text-white">{{ t('voice.pages.llm.testTitle') }}</span>
            <span class="text-sm" :class="llmHealth.ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-red-600 dark:text-red-300'">
              {{ llmHealth.ok ? t('voice.settings.testOk') : t('voice.settings.testFailed') }}
            </span>
          </div>
          <p v-if="llmHealth.message" class="mt-2 break-words text-xs text-gray-dark-30 dark:text-gray-light-10">{{ llmHealth.message }}</p>
        </VCard>
      </VCard>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VCheckbox, VSelect, VTextarea, VTextField, VIcon } from 'vuesp-components/components';

import VoiceApiKeyField from '@/components/voice/VoiceApiKeyField.vue';
import VoiceHintButtons from '@/components/voice/VoiceHintButtons.vue';
import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { api } from '@/utils/helpers.ts';
import {
  parseFiniteNumber,
  isLocalProviderUrl,
  voiceProviderLabel,
  voiceProviderModels,
  voiceProviderOptions,
  resolveProviderModel,
  resolveProviderUrl,
  VOICE_LLM_KNOWN_MODELS,
  VOICE_LLM_KNOWN_URLS,
  VOICE_LLM_PROVIDER_DEFAULTS,
} from '@/utils/voiceSettings.ts';
import type {
  IVoiceHealthResponse,
  IVoiceHealthResult,
  IVoiceLabLlmModelsResponse,
  IVoiceSelectOption,
} from '@/types/voice.ts';
import {
  parseHeaderObject,
  parseJsonObject,
  type TVoiceLlmProvider,
} from '@root/shared/voiceSettings.ts';

interface ILlmPreset {
  key: string;
  labelKey: string;
  provider: TVoiceLlmProvider;
  url: string;
}

const LLM_PROVIDERS: readonly TVoiceLlmProvider[] = ['openai', 'ollama'];
const LLM_PRESETS: readonly ILlmPreset[] = [
  { key: 'ollama', labelKey: 'voice.pages.llm.presets.ollama', provider: 'ollama', url: 'http://127.0.0.1:11434' },
  { key: 'llamacpp', labelKey: 'voice.pages.llm.presets.llamacpp', provider: 'openai', url: 'http://127.0.0.1:8080/v1' },
  { key: 'vllm', labelKey: 'voice.pages.llm.presets.vllm', provider: 'openai', url: 'http://127.0.0.1:8000/v1' },
  { key: 'lmstudio', labelKey: 'voice.pages.llm.presets.lmstudio', provider: 'openai', url: 'http://127.0.0.1:1234/v1' },
  { key: 'localai', labelKey: 'voice.pages.llm.presets.localai', provider: 'openai', url: 'http://127.0.0.1:8080/v1' },
  { key: 'openai', labelKey: 'voice.pages.llm.presets.openai', provider: 'openai', url: 'https://api.openai.com/v1' },
];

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

const isTesting = ref(false);
const testError = ref('');
const llmHealth = ref<IVoiceHealthResult | null>(null);
const isLoadingModels = ref(false);
const modelsError = ref('');
const loadedModels = ref<string[]>([]);
const modelsLoaded = ref(false);

const providerOptions = computed<IVoiceSelectOption[]>(() =>
  voiceProviderOptions('llm', LLM_PROVIDERS, t),
);
const providerLabel = computed(() => voiceProviderLabel('llm', form.value.llm.provider, t));
const models = computed(() => voiceProviderModels(catalog.value, 'llm', form.value.llm.provider));
const showApiKey = computed(() => form.value.llm.provider === 'openai' && !isLocalProviderUrl(form.value.llm.url));
const hasSavedApiKey = computed(() =>
  Boolean(form.value.llm.hasApiKey) && form.value.llm.provider === savedProviders.value.llm,
);
const urlPlaceholder = computed(() =>
  form.value.llm.provider === 'openai'
    ? t('voice.pages.llm.openaiUrlExample')
    : t('voice.pages.llm.ollamaUrlExample'),
);

const extraHeadersError = computed(() => {
  const raw = form.value.llm.extraHeaders;
  if (!raw.trim()) return '';
  const parsed = parseHeaderObject(raw);
  if (parsed.ok) return '';
  return parsed.error.startsWith('header "')
    ? t('voice.pages.llm.headersMustBeStrings')
    : t('voice.pages.llm.invalidJson');
});

const extraBodyError = computed(() => {
  const raw = form.value.llm.extraBody;
  if (!raw.trim()) return '';
  const parsed = parseJsonObject(raw);
  return parsed.ok ? '' : t('voice.pages.llm.invalidJson');
});

const applyPreset = (preset: ILlmPreset): void => {
  const defaults = VOICE_LLM_PROVIDER_DEFAULTS[preset.provider];
  form.value.llm.provider = preset.provider;
  form.value.llm.url = preset.url;
  form.value.llm.model = resolveProviderModel(
    form.value.llm.model,
    defaults.model,
    VOICE_LLM_KNOWN_MODELS,
  );
  modelsError.value = '';
  loadedModels.value = [];
  modelsLoaded.value = false;
};

const onProviderChange = (item: IVoiceSelectOption): void => {
  if (item.value !== 'openai' && item.value !== 'ollama') return;
  const provider = item.value;
  const defaults = VOICE_LLM_PROVIDER_DEFAULTS[provider];
  form.value.llm.provider = provider;
  form.value.llm.url = resolveProviderUrl(form.value.llm.url, defaults.url, VOICE_LLM_KNOWN_URLS);
  form.value.llm.model = defaults.model;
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

const formApiKey = (): string | null | undefined => {
  if (!showApiKey.value) return undefined;
  return clearFlags.value.llm ? null : form.value.llm.apiKey.trim();
};

const onSave = async (): Promise<void> => {
  if (extraHeadersError.value || extraBodyError.value) {
    actionError.value = extraHeadersError.value || extraBodyError.value;
    return;
  }
  await save();
};

const testConnection = async (): Promise<void> => {
  if (isTesting.value) return;
  if (extraHeadersError.value || extraBodyError.value) {
    testError.value = extraHeadersError.value || extraBodyError.value;
    return;
  }
  isTesting.value = true;
  testError.value = '';
  llmHealth.value = null;
  try {
    const response = await api.post<IVoiceHealthResponse>('/voice/settings/test', {
      body: JSON.stringify({
        llm: {
          provider: form.value.llm.provider,
          url: form.value.llm.url,
          model: form.value.llm.model,
          apiKey: formApiKey(),
          systemPrompt: form.value.llm.systemPrompt,
          temperature: form.value.llm.temperature,
          toolsEnabled: form.value.llm.toolsEnabled,
          topP: form.value.llm.topP,
          maxTokens: form.value.llm.maxTokens,
          numCtx: form.value.llm.numCtx,
          keepAlive: form.value.llm.keepAlive,
          extraHeaders: form.value.llm.extraHeaders,
          extraBody: form.value.llm.extraBody,
        },
      }),
    });
    llmHealth.value = response.results.llm;
  } catch (error) {
    testError.value = error instanceof Error && error.message
      ? error.message
      : t('voice.settings.testFailed');
  } finally {
    isTesting.value = false;
  }
};

const loadModels = async (): Promise<void> => {
  if (isLoadingModels.value) return;
  if (extraHeadersError.value) {
    modelsError.value = extraHeadersError.value;
    return;
  }
  isLoadingModels.value = true;
  modelsError.value = '';
  loadedModels.value = [];
  modelsLoaded.value = false;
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
    loadedModels.value = Array.isArray(response.models) ? response.models : [];
    modelsLoaded.value = true;
  } catch (error) {
    modelsError.value = error instanceof Error && error.message
      ? error.message
      : t('voice.pages.llm.modelsError');
  } finally {
    isLoadingModels.value = false;
  }
};
</script>
