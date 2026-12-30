import { onMounted, ref, watch } from 'vue';
import { useToast } from 'vuesp-components/composables';

import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_PROVIDER_CATALOG,
  type IVoiceProviderCatalog,
  type IVoiceSettings,
} from '@root/shared/voiceSettings.ts';
import { translate } from '@/i18n/index.ts';
import { api } from '@/utils/helpers.ts';
import {
  buildVoiceSettingsPayload,
  clonePublicVoiceSettings,
} from '@/utils/voiceSettings.ts';
import type {
  IVoiceSettingsResponse,
  IVoiceSettingsSaveResponse,
  TVoiceSettingsSection,
} from '@/types/voice.ts';

const form = ref<IVoiceSettings>(clonePublicVoiceSettings(DEFAULT_VOICE_SETTINGS));
const savedSettings = ref<IVoiceSettings | null>(null);
const catalog = ref<IVoiceProviderCatalog>(VOICE_PROVIDER_CATALOG);
const isLoading = ref(true);
const loadError = ref('');
const isSaving = ref(false);
const actionError = ref('');
const savedMessage = ref('');
const clearFlags = ref<Record<TVoiceSettingsSection, boolean>>({ asr: false, tts: false, llm: false });
const savedProviders = ref<Record<TVoiceSettingsSection, string>>({
  asr: DEFAULT_VOICE_SETTINGS.asr.provider,
  tts: DEFAULT_VOICE_SETTINGS.tts.provider,
  llm: DEFAULT_VOICE_SETTINGS.llm.provider,
});

let loadPromise: Promise<void> | null = null;

const toast = useToast();

watch(savedMessage, message => {
  if (message) toast.success(message, { duration: 4000 });
});

watch(actionError, message => {
  if (message) toast.error(message, { duration: 8000 });
});

const resetClearFlags = (): void => {
  clearFlags.value = { asr: false, tts: false, llm: false };
};

const applySettings = (settings: IVoiceSettings): void => {
  form.value = clonePublicVoiceSettings(settings);
  savedSettings.value = clonePublicVoiceSettings(settings);
  savedProviders.value = {
    asr: settings.asr.provider,
    tts: settings.tts.provider,
    llm: settings.llm.provider,
  };
  resetClearFlags();
};

const setApiKey = (section: TVoiceSettingsSection, value: string): void => {
  if (section === 'asr') form.value.asr.apiKey = value;
  else if (section === 'tts') form.value.tts.apiKey = value;
  else form.value.llm.apiKey = value;
};

const onApiKeyInput = (section: TVoiceSettingsSection, value: string): void => {
  setApiKey(section, value);
  if (value.trim()) {
    clearFlags.value = { ...clearFlags.value, [section]: false };
  }
};

const requestClearApiKey = (section: TVoiceSettingsSection): void => {
  setApiKey(section, '');
  clearFlags.value = { ...clearFlags.value, [section]: true };
};

const load = (): Promise<void> => {
  if (loadPromise) return loadPromise;
  isLoading.value = true;
  loadError.value = '';
  loadPromise = (async () => {
    try {
      const response = await api.get<IVoiceSettingsResponse>('/voice/settings');
      applySettings(response.settings);
      if (response.catalog) catalog.value = response.catalog;
    } catch (error) {
      loadError.value = error instanceof Error && error.message
        ? error.message
        : translate('voice.settings.loadFailed');
    } finally {
      isLoading.value = false;
      loadPromise = null;
    }
  })();
  return loadPromise;
};

const save = async (): Promise<boolean> => {
  if (isSaving.value) return false;
  isSaving.value = true;
  actionError.value = '';
  savedMessage.value = '';
  try {
    const response = await api.put<IVoiceSettingsSaveResponse>('/voice/settings', {
      body: JSON.stringify({
        settings: buildVoiceSettingsPayload(form.value, clearFlags.value),
      }),
    });
    applySettings(response.settings);
    savedMessage.value = translate('voice.settings.saved');
    return true;
  } catch (error) {
    actionError.value = error instanceof Error && error.message
      ? error.message
      : translate('voice.settings.saveFailed');
    return false;
  } finally {
    isSaving.value = false;
  }
};

export const useVoiceSettingsPage = () => {
  onMounted(() => {
    void load();
  });

  return {
    form,
    savedSettings,
    catalog,
    isLoading,
    loadError,
    isSaving,
    actionError,
    savedMessage,
    clearFlags,
    savedProviders,
    load,
    save,
    onApiKeyInput,
    requestClearApiKey,
  };
};
