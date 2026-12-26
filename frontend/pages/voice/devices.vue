<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1>{{ t('voice.pages.devices.title') }}</h1>
        <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.devices.subtitle') }}</p>
        <p class="mt-1 max-w-2xl text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.devices.applyHint') }}</p>
      </div>
      <VButton
        type="icon"
        variant="outline"
        color="gray"
        :loading="isRefreshing"
        :disabled="isRefreshing || isLoading"
        :aria-label="t('voice.pages.devices.refresh')"
        :title="t('voice.pages.devices.refresh')"
        @click="onRefresh"
      >
        <VIcon v-if="!isRefreshing" name="refresh" class="size-4" />
      </VButton>
    </div>

    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.pages.devices.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VAlert v-if="actionError" variant="error" :title="actionError" />
      <VAlert v-if="statusMessage" variant="success" :title="statusMessage" />

      <VCard variant="glass" padding="lg">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.devices.profiles.sectionTitle') }}</h2>
            <p class="mt-1 max-w-2xl text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.devices.profiles.sectionHint') }}</p>
          </div>
          <VButton color="blue" @click="openCreateProfile">
            <VIcon name="add" class="mr-1 size-4" />
            {{ t('voice.pages.devices.actions.addProfile') }}
          </VButton>
        </div>

        <p v-if="!profiles.length" class="mt-4 text-sm text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.pages.devices.profiles.empty') }}
        </p>

        <div v-else class="mt-4 flex flex-col gap-2">
          <VCard
            v-for="profile in profiles"
            :key="profile.id"
            variant="outline"
            padding="none"
          >
            <div class="flex flex-wrap items-start justify-between gap-3 px-4 py-3">
              <div class="min-w-0 flex flex-col gap-1">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="text-sm font-semibold text-gray-dark-40 dark:text-white">{{ profile.name }}</span>
                  <span
                    v-for="badge in profileBadges(profile)"
                    :key="badge"
                    class="rounded-full bg-gray-light-30/60 px-2 py-1 text-xs font-medium text-gray-dark-30 dark:bg-white/10 dark:text-gray-light-10"
                  >
                    {{ badge }}
                  </span>
                </div>
                <p class="break-words text-xs text-gray-dark-30 dark:text-gray-light-10">{{ profileSummary(profile) }}</p>
                <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                  {{ t('voice.pages.devices.profiles.assigned', { count: assignedCounts[profile.id] ?? 0 }) }}
                </p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <VButton size="sm" variant="outline" color="gray" @click="openEditProfile(profile)">
                  <VIcon name="edit" class="mr-1 size-4" />
                  {{ t('voice.pages.devices.actions.edit') }}
                </VButton>
                <VButton
                  type="icon"
                  size="sm"
                  variant="outline"
                  color="red"
                  :aria-label="t('voice.pages.devices.profiles.delete')"
                  :title="t('voice.pages.devices.profiles.delete')"
                  @click="requestDeleteProfile(profile)"
                >
                  <VIcon name="trash" class="size-4" />
                </VButton>
              </div>
            </div>
          </VCard>
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <div>
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.devices.endpoint.sectionTitle') }}</h2>
          <p class="mt-1 max-w-2xl text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.devices.endpoint.sectionHint') }}</p>
        </div>

        <p v-if="!endpoints.length" class="mt-4 text-sm text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.pages.devices.endpoint.empty') }}
        </p>

        <div v-else class="mt-4 flex flex-col gap-4">
          <VCard variant="outline" padding="none">
            <div class="flex flex-col gap-3 px-4 py-3">
              <h3 class="text-sm font-semibold text-gray-dark-40 dark:text-white">{{ t('voice.pages.devices.bulk.title') }}</h3>
              <div class="flex flex-wrap items-end gap-3">
                <div class="w-56 max-w-full">
                  <VSelect
                    :model-value="bulkKindLabel"
                    :items="bulkKindOptions"
                    :label="t('voice.pages.devices.bulk.kindFilter')"
                    hide-message
                    @change="onBulkKindChange"
                  />
                </div>
                <div class="w-56 max-w-full">
                  <VSelect
                    :model-value="bulkProfileLabel"
                    :items="profileSelectOptions"
                    :label="t('voice.pages.devices.bulk.profile')"
                    hide-message
                    @change="onBulkProfileChange"
                  />
                </div>
                <VButton
                  color="blue"
                  :loading="isBulkAssigning"
                  :disabled="isBulkAssigning"
                  @click="assignBulk"
                >
                  {{ isBulkAssigning ? t('voice.pages.devices.bulk.assigning') : t('voice.pages.devices.bulk.assign') }}
                </VButton>
              </div>
            </div>
          </VCard>

          <div class="flex flex-col gap-2">
            <VCard
              v-for="endpoint in endpoints"
              :key="endpoint.id"
              variant="outline"
              padding="none"
            >
              <div class="flex flex-col gap-3 px-4 py-3">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div class="min-w-0 flex flex-col gap-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <span class="inline-flex items-center gap-2 text-xs text-gray-dark-30 dark:text-gray-light-10">
                        <span
                          class="size-2 rounded-full"
                          :class="sessionFor(endpoint.id) ? 'bg-emerald-500' : 'bg-gray-400 dark:bg-white/30'"
                        ></span>
                        {{ sessionFor(endpoint.id) ? t('voice.pages.devices.endpoint.online') : t('voice.pages.devices.endpoint.offline') }}
                      </span>
                      <span class="text-sm font-semibold text-gray-dark-40 dark:text-white">{{ endpoint.name }}</span>
                      <span class="rounded-full bg-gray-light-30/60 px-2 py-1 text-xs font-medium text-gray-dark-30 dark:bg-white/10 dark:text-gray-light-10">
                        {{ endpointKindLabel(endpoint.deviceKind) }}
                      </span>
                      <span
                        v-for="badge in endpointBadges(endpoint)"
                        :key="badge"
                        class="rounded-full bg-cyan-main/10 px-2 py-1 text-xs font-medium text-cyan-main"
                      >
                        {{ badge }}
                      </span>
                    </div>
                    <p class="break-words text-xs text-gray-dark-30 dark:text-gray-light-10">
                      {{ t('voice.pages.devices.endpoint.model') }}: {{ endpoint.model }} · {{ t('voice.pages.devices.endpoint.deviceId') }}: {{ endpoint.deviceId }}
                      <template v-if="endpoint.firmware"> · {{ t('voice.pages.devices.endpoint.firmware') }}: {{ endpoint.firmware }}</template>
                    </p>
                    <p v-if="endpointCapabilities(endpoint)" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                      {{ endpointCapabilities(endpoint) }}
                    </p>
                    <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                      <template v-if="sessionFor(endpoint.id)">
                        {{ t('voice.pages.devices.endpoint.connectedAt', { time: sessionConnectedAt(endpoint.id) }) }}
                      </template>
                      <template v-else>
                        {{ t('voice.pages.devices.endpoint.lastSeen', { time: formatTime(endpoint.lastSeenAt) }) }}
                      </template>
                    </p>
                    <p v-if="sessionFor(endpoint.id)" class="text-xs text-cyan-main">
                      {{ sessionInfo(endpoint.id) }}
                    </p>
                  </div>
                  <div class="flex flex-wrap items-end gap-2">
                    <div class="w-56 max-w-full">
                      <VSelect
                        :model-value="endpointProfileLabel(endpoint)"
                        :items="profileSelectOptions"
                        :label="t('voice.pages.devices.endpoint.profile')"
                        :disabled="Boolean(endpointBusy[endpoint.id])"
                        hide-message
                        @change="onEndpointProfileChange(endpoint, $event)"
                      />
                    </div>
                    <VButton
                      type="icon"
                      size="sm"
                      variant="outline"
                      color="red"
                      :disabled="Boolean(sessionFor(endpoint.id)) || Boolean(endpointBusy[endpoint.id]) || isDeletingEndpoint"
                      :aria-label="t('voice.pages.devices.endpoint.delete')"
                      :title="sessionFor(endpoint.id) ? t('voice.pages.devices.endpoint.deleteOnline') : t('voice.pages.devices.endpoint.delete')"
                      @click="requestDeleteEndpoint(endpoint)"
                    >
                      <VIcon name="trash" class="size-4" />
                    </VButton>
                  </div>
                </div>
                <p v-if="endpointBusy[endpoint.id]" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                  {{ t('voice.pages.devices.endpoint.saving') }}
                </p>
              </div>
            </VCard>
          </div>
        </div>
      </VCard>
    </div>

    <VDialog
      v-if="isEditorOpen"
      :title="editorTitle"
      size="lg"
      @close="closeProfileEditor"
    >
      <div class="flex flex-col gap-4">
        <VTextField
          v-model="editorName"
          :label="t('voice.pages.devices.editor.name')"
          :placeholder="t('voice.pages.devices.editor.namePlaceholder')"
          hide-message
        />

        <div class="flex items-center gap-2">
          <VCheckbox
            :model-value="editorOverrideTts"
            @update:model-value="editorOverrideTts = $event"
          />
          <span class="text-sm text-gray-dark-40 dark:text-white">{{ t('voice.pages.devices.editor.overrideTts') }}</span>
        </div>

        <div v-if="editorOverrideTts" class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <VSelect
            :model-value="editorProviderLabel"
            :items="providerOptions"
            :label="t('voice.pages.devices.editor.provider')"
            hide-message
            @change="onEditorProviderChange"
          />
          <VSelect
            :model-value="editorOutputLabel"
            :items="outputOptions"
            :label="t('voice.pages.devices.editor.output')"
            hide-message
            @change="onEditorOutputChange"
          />
          <VSelect
            :model-value="editorVoiceLabel"
            :items="voiceOptions"
            :label="t('voice.pages.devices.editor.voice')"
            hide-message
            @change="onEditorVoiceChange"
          />
          <VSelect
            :model-value="editorModelLabel"
            :items="modelOptions"
            :label="t('voice.pages.devices.editor.model')"
            hide-message
            @change="onEditorModelChange"
          />
          <VTextField
            :model-value="editorForm.sampleRate"
            :label="t('voice.pages.devices.editor.sampleRate')"
            type="number"
            hide-message
            @update:model-value="onEditorSampleRateInput"
          />
          <VTextField
            v-model="editorForm.url"
            :label="t('voice.pages.devices.editor.url')"
            hide-message
          />
        </div>

        <div v-if="editorOverrideTts && showEditorApiKey" class="flex flex-col gap-2">
          <VoiceApiKeyField
            :model-value="editorForm.apiKey"
            :label="t('voice.pages.devices.editor.apiKey')"
            :placeholder="editorApiKeyPlaceholder"
            :has-api-key="Boolean(editorInitialApiKey)"
            :is-clearing="editorForm.clearApiKey"
            @update:model-value="onEditorApiKeyInput"
            @request-clear="onEditorRequestClearApiKey"
          />
          <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.devices.editor.apiKeyHint') }}</p>
        </div>

        <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.devices.editor.inheritHint') }}</p>

        <VAlert v-if="editorError" variant="error" :title="editorError" />
      </div>

      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isSavingProfile" @click="closeProfileEditor">
          {{ t('voice.pages.devices.actions.cancel') }}
        </VButton>
        <VButton color="blue" :loading="isSavingProfile" :disabled="isSavingProfile" @click="saveProfile">
          {{ isSavingProfile ? t('voice.pages.devices.actions.saving') : t('voice.pages.devices.actions.save') }}
        </VButton>
      </div>
    </VDialog>

    <VDialog
      v-if="profileDeleteTarget"
      :title="t('voice.pages.devices.profiles.deleteTitle')"
      size="sm"
      @close="closeProfileDelete"
    >
      <p class="text-sm leading-relaxed text-gray-dark-30 dark:text-gray-light-10">
        {{ t('voice.pages.devices.profiles.deleteConfirm', { name: profileDeleteTarget.name }) }}
      </p>
      <VAlert v-if="profileDeleteError" variant="error" :title="profileDeleteError" class="mt-4" />
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isDeletingProfile" @click="closeProfileDelete">
          {{ t('voice.pages.devices.actions.cancel') }}
        </VButton>
        <VButton color="red" :loading="isDeletingProfile" :disabled="isDeletingProfile" @click="confirmDeleteProfile">
          {{ t('voice.pages.devices.actions.delete') }}
        </VButton>
      </div>
    </VDialog>

    <VDialog
      v-if="endpointDeleteTarget"
      :title="t('voice.pages.devices.endpoint.deleteTitle')"
      size="sm"
      @close="closeEndpointDelete"
    >
      <p class="text-sm leading-relaxed text-gray-dark-30 dark:text-gray-light-10">
        {{ t('voice.pages.devices.endpoint.deleteConfirm', { name: endpointDeleteTarget.name, id: endpointDeleteTarget.id }) }}
      </p>
      <VAlert v-if="endpointDeleteError" variant="error" :title="endpointDeleteError" class="mt-4" />
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isDeletingEndpoint" @click="closeEndpointDelete">
          {{ t('voice.pages.devices.actions.cancel') }}
        </VButton>
        <VButton color="red" :loading="isDeletingEndpoint" :disabled="isDeletingEndpoint" @click="confirmDeleteEndpoint">
          {{ t('voice.pages.devices.actions.delete') }}
        </VButton>
      </div>
    </VDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import {
  VAlert,
  VButton,
  VCard,
  VCheckbox,
  VDialog,
  VSelect,
  VTextField,
  VIcon,
} from 'vuesp-components/components';

import VoiceApiKeyField from '@/components/voice/VoiceApiKeyField.vue';
import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { api } from '@/utils/helpers.ts';
import {
  DEFAULT_VOICE_SETTINGS,
  VOICE_TTS_PROVIDERS,
  type IVoiceSettings,
  type TVoiceTtsOutput,
  type TVoiceTtsProvider,
} from '@root/shared/voiceSettings.ts';
import type { IVoiceEndpoint, IVoiceProfile } from '@root/shared/voiceProfiles.ts';
import type { IVoiceSelectOption } from '@/types/voice.ts';
import type {
  IVoiceAssignPayload,
  IVoiceAssignResponse,
  IVoiceEndpointResponse,
  IVoiceEndpointUpdatePayload,
  IVoiceOkResponse,
  IVoiceProfilePayload,
  IVoiceProfileResponse,
  IVoiceProfilesResponse,
  IVoiceTtsOverrideForm,
  IVoiceTtsOverridePayload,
} from '@/types/voiceDevices.ts';
import {
  VOICE_TTS_OUTPUT_VALUES,
  applyVoiceTtsProviderDefaults,
  buildProfileTtsForm,
  editorProfileApiKey,
  editorProfileApiKeyCleared,
  endpointCapabilityBadges,
  formatEndpointCapabilities,
  formatProfileOverridesSummary,
  formatVoiceDeviceTimestamp,
  profileOverrideBadges,
  shouldShowTtsApiKey,
  voiceDeviceErrorMessage,
  voiceEndpointKindFilterOptions,
  voiceEndpointKindLabel,
  voiceTtsModelOptions,
  voiceTtsProviderDefaults,
  voiceTtsVoiceOptions,
  type TVoiceEndpointKindFilter,
} from '@/utils/voiceDevices.ts';
import {
  clonePublicVoiceSettings,
  parseFiniteNumber,
  voiceProviderLabel,
  voiceProviderOptions,
} from '@/utils/voiceSettings.ts';

const { t, locale } = useI18n();

const profiles = ref<IVoiceProfile[]>([]);
const endpoints = ref<IVoiceEndpoint[]>([]);
const activeSessions = ref<IVoiceProfilesResponse['activeSessions']>([]);
const defaultSettings = ref<IVoiceSettings>(clonePublicVoiceSettings(DEFAULT_VOICE_SETTINGS));

const isLoading = ref(true);
const isRefreshing = ref(false);
const loadError = ref('');
const actionError = ref('');
const statusMessage = ref('');
const endpointBusy = ref<Record<string, boolean>>({});

const isBulkAssigning = ref(false);
const bulkKind = ref<TVoiceEndpointKindFilter>('all');
const bulkProfileId = ref('');

const isEditorOpen = ref(false);
const editingProfile = ref<IVoiceProfile | null>(null);
const editorName = ref('');
const editorOverrideTts = ref(true);
const editorForm = ref<IVoiceTtsOverrideForm>(buildProfileTtsForm(undefined, DEFAULT_VOICE_SETTINGS.tts));
const editorInitialApiKey = ref('');
const editorInitialApiKeyCleared = ref(false);
const editorError = ref('');
const isSavingProfile = ref(false);

const profileDeleteTarget = ref<IVoiceProfile | null>(null);
const profileDeleteError = ref('');
const isDeletingProfile = ref(false);

const endpointDeleteTarget = ref<IVoiceEndpoint | null>(null);
const endpointDeleteError = ref('');
const isDeletingEndpoint = ref(false);

const providerOptions = computed<IVoiceSelectOption[]>(() =>
  voiceProviderOptions('tts', VOICE_TTS_PROVIDERS, t));

const outputOptions = computed<IVoiceSelectOption[]>(() =>
  VOICE_TTS_OUTPUT_VALUES.map(value => ({
    value,
    name: t(`voice.pages.devices.outputs.${value}`),
  })));

const profileSelectOptions = computed<IVoiceSelectOption[]>(() => [
  { value: '', name: t('voice.pages.devices.defaultProfile') },
  ...profiles.value.map(profile => ({ value: profile.id, name: profile.name })),
]);

const bulkKindOptions = computed<IVoiceSelectOption[]>(() =>
  voiceEndpointKindFilterOptions(t));

const bulkKindLabel = computed(() =>
  bulkKindOptions.value.find(item => item.value === bulkKind.value)?.name ?? '');

const bulkProfileLabel = computed(() =>
  profileSelectOptions.value.find(item => item.value === bulkProfileId.value)?.name
  ?? t('voice.pages.devices.defaultProfile'));

const editorTitle = computed(() => editingProfile.value
  ? t('voice.pages.devices.editor.editTitle')
  : t('voice.pages.devices.editor.createTitle'));

const editorProviderLabel = computed(() =>
  voiceProviderLabel('tts', editorForm.value.provider, t));

const editorOutputLabel = computed(() =>
  outputOptions.value.find(item => item.value === editorForm.value.output)?.name ?? editorForm.value.output);

const voiceOptions = computed<IVoiceSelectOption[]>(() =>
  voiceTtsVoiceOptions(editorForm.value.provider, editorForm.value.voice, t));

const modelOptions = computed<IVoiceSelectOption[]>(() =>
  voiceTtsModelOptions(editorForm.value.provider, editorForm.value.model));

const editorVoiceLabel = computed(() =>
  voiceOptions.value.find(item => item.value === editorForm.value.voice)?.name ?? editorForm.value.voice);

const editorModelLabel = computed(() =>
  modelOptions.value.find(item => item.value === editorForm.value.model)?.name ?? editorForm.value.model);

const showEditorApiKey = computed(() =>
  shouldShowTtsApiKey(editorForm.value.provider, editorForm.value.url));

const editorApiKeyPlaceholder = computed(() => {
  if (editorInitialApiKeyCleared.value) return t('voice.pages.devices.editor.apiKeyCleared');
  return editorInitialApiKey.value || defaultSettings.value.tts.hasApiKey
    ? t('voice.pages.devices.editor.apiKeySaved')
    : t('voice.pages.devices.editor.apiKeyPlaceholder');
});

const assignedCounts = computed<Record<string, number>>(() => {
  const counts: Record<string, number> = {};
  for (const endpoint of endpoints.value) {
    if (endpoint.profileId) counts[endpoint.profileId] = (counts[endpoint.profileId] ?? 0) + 1;
  }
  return counts;
});

const activeSessionsByEndpoint = computed<Record<string, IVoiceProfilesResponse['activeSessions'][number]>>(() => {
  const map: Record<string, IVoiceProfilesResponse['activeSessions'][number]> = {};
  for (const session of activeSessions.value) map[session.endpointId] = session;
  return map;
});

const sessionFor = (endpointId: string) => activeSessionsByEndpoint.value[endpointId];

const sessionConnectedAt = (endpointId: string): string => {
  const session = sessionFor(endpointId);
  return session ? formatVoiceDeviceTimestamp(session.connectedAt, locale.value) : '';
};

const sessionInfo = (endpointId: string): string => {
  const session = sessionFor(endpointId);
  if (!session) return '';
  return t('voice.pages.devices.endpoint.sessionInfo', {
    profile: session.profileName,
    output: t(`voice.pages.devices.outputs.${session.ttsOutput}`),
  });
};

const clearNotices = (): void => {
  actionError.value = '';
  statusMessage.value = '';
};

const applyResponse = (response: IVoiceProfilesResponse): void => {
  profiles.value = response.profiles;
  endpoints.value = response.endpoints;
  activeSessions.value = response.activeSessions;
  defaultSettings.value = clonePublicVoiceSettings(response.defaultSettings);
};

const reload = async (): Promise<boolean> => {
  try {
    const response = await api.get<IVoiceProfilesResponse>('/voice/profiles');
    applyResponse(response);
    return true;
  } catch (error) {
    actionError.value = voiceDeviceErrorMessage(error, t, t('voice.pages.devices.messages.refreshFailed'));
    return false;
  }
};

const loadInitial = async (): Promise<void> => {
  isLoading.value = true;
  loadError.value = '';
  try {
    const response = await api.get<IVoiceProfilesResponse>('/voice/profiles');
    applyResponse(response);
  } catch (error) {
    loadError.value = voiceDeviceErrorMessage(error, t, t('voice.pages.devices.loadFailed'));
  } finally {
    isLoading.value = false;
  }
};

const onRefresh = async (): Promise<void> => {
  if (isRefreshing.value || isLoading.value) return;
  isRefreshing.value = true;
  clearNotices();
  await reload();
  isRefreshing.value = false;
};

const profileSummary = (profile: IVoiceProfile): string =>
  formatProfileOverridesSummary(profile.overrides, t);

const profileBadges = (profile: IVoiceProfile): string[] =>
  profileOverrideBadges(profile.overrides, t);

const endpointKindLabel = (kind: IVoiceEndpoint['deviceKind']): string =>
  voiceEndpointKindLabel(kind, t);

const endpointCapabilities = (endpoint: IVoiceEndpoint): string =>
  formatEndpointCapabilities(endpoint.capabilities, t);

const endpointBadges = (endpoint: IVoiceEndpoint): string[] =>
  endpointCapabilityBadges(endpoint.capabilities, t);

const formatTime = (value: string): string =>
  formatVoiceDeviceTimestamp(value, locale.value);

const endpointProfileLabel = (endpoint: IVoiceEndpoint): string => {
  const value = endpoint.profileId ?? '';
  return profileSelectOptions.value.find(item => item.value === value)?.name
    ?? endpoint.profileId
    ?? t('voice.pages.devices.defaultProfile');
};

const setEndpointBusy = (endpointId: string, busy: boolean): void => {
  const next = { ...endpointBusy.value };
  if (busy) next[endpointId] = true;
  else delete next[endpointId];
  endpointBusy.value = next;
};

const onEndpointProfileChange = async (endpoint: IVoiceEndpoint, item: IVoiceSelectOption): Promise<void> => {
  if (endpointBusy.value[endpoint.id]) return;
  clearNotices();
  setEndpointBusy(endpoint.id, true);
  try {
    const payload: IVoiceEndpointUpdatePayload = { profileId: item.value || null };
    await api.put<IVoiceEndpointResponse>(
      `/voice/endpoints/${encodeURIComponent(endpoint.id)}`,
      { body: JSON.stringify(payload) },
    );
    if (await reload()) statusMessage.value = t('voice.pages.devices.messages.endpointUpdated');
  } catch (error) {
    actionError.value = voiceDeviceErrorMessage(error, t, t('voice.pages.devices.errors.generic'));
  } finally {
    setEndpointBusy(endpoint.id, false);
  }
};

const onBulkKindChange = (item: IVoiceSelectOption): void => {
  bulkKind.value = item.value as TVoiceEndpointKindFilter;
};

const onBulkProfileChange = (item: IVoiceSelectOption): void => {
  bulkProfileId.value = item.value;
};

const assignBulk = async (): Promise<void> => {
  if (isBulkAssigning.value) return;
  clearNotices();
  isBulkAssigning.value = true;
  try {
    const kind = bulkKind.value;
    const payload: IVoiceAssignPayload = {
      profileId: bulkProfileId.value || null,
      ...(kind !== 'all' ? { deviceKind: kind } : {}),
    };
    const response = await api.post<IVoiceAssignResponse>(
      '/voice/endpoints/assign',
      { body: JSON.stringify(payload) },
    );
    if (await reload()) {
      statusMessage.value = t('voice.pages.devices.messages.bulkAssigned', { count: response.updated });
    }
  } catch (error) {
    actionError.value = voiceDeviceErrorMessage(error, t, t('voice.pages.devices.errors.generic'));
  } finally {
    isBulkAssigning.value = false;
  }
};

const openCreateProfile = (): void => {
  editingProfile.value = null;
  editorName.value = '';
  editorOverrideTts.value = true;
  editorForm.value = buildProfileTtsForm(undefined, defaultSettings.value.tts);
  editorInitialApiKey.value = '';
  editorInitialApiKeyCleared.value = false;
  editorError.value = '';
  isEditorOpen.value = true;
};

const openEditProfile = (profile: IVoiceProfile): void => {
  editingProfile.value = profile;
  editorName.value = profile.name;
  editorOverrideTts.value = Object.keys(profile.overrides.tts ?? {}).length > 0;
  editorForm.value = buildProfileTtsForm(profile.overrides, defaultSettings.value.tts);
  editorInitialApiKey.value = editorProfileApiKey(profile.overrides);
  editorInitialApiKeyCleared.value = editorProfileApiKeyCleared(profile.overrides);
  editorError.value = '';
  isEditorOpen.value = true;
};

const closeProfileEditor = (): void => {
  if (isSavingProfile.value) return;
  isEditorOpen.value = false;
  editingProfile.value = null;
  editorError.value = '';
};

const isTtsProvider = (value: string): value is TVoiceTtsProvider =>
  (VOICE_TTS_PROVIDERS as readonly string[]).includes(value);

const onEditorProviderChange = (item: IVoiceSelectOption): void => {
  if (!isTtsProvider(item.value)) return;
  editorForm.value = applyVoiceTtsProviderDefaults(editorForm.value, item.value);
};

const onEditorOutputChange = (item: IVoiceSelectOption): void => {
  if ((VOICE_TTS_OUTPUT_VALUES as readonly string[]).includes(item.value)) {
    editorForm.value.output = item.value as TVoiceTtsOutput;
  }
};

const onEditorModelChange = (item: IVoiceSelectOption): void => {
  const model = item.value;
  editorForm.value.model = model;
  if (editorForm.value.provider === 'sherpa') {
    const match = /^vits-piper-ru_RU-(.+)-medium$/.exec(model);
    if (match?.[1]) editorForm.value.voice = match[1];
  } else if (editorForm.value.provider === 'gigaedge' && !editorForm.value.voice.trim()) {
    editorForm.value.voice = voiceTtsProviderDefaults('gigaedge').voice;
  }
};

const onEditorVoiceChange = (item: IVoiceSelectOption): void => {
  const voice = item.value;
  editorForm.value.voice = voice;
  if (editorForm.value.provider === 'sherpa') {
    editorForm.value.model = `vits-piper-ru_RU-${voice}-medium`;
  } else if (editorForm.value.provider === 'gigaedge') {
    editorForm.value.model = voiceTtsProviderDefaults('gigaedge').model;
  }
};

const onEditorSampleRateInput = (value: string): void => {
  const trimmed = value.trim();
  if (!trimmed) return;
  const parsed = parseFiniteNumber(trimmed);
  if (parsed !== null) editorForm.value.sampleRate = Math.round(parsed);
};

const onEditorApiKeyInput = (value: string): void => {
  editorForm.value.apiKey = value;
  if (value.trim()) editorForm.value.clearApiKey = false;
};

const onEditorRequestClearApiKey = (): void => {
  editorForm.value.apiKey = '';
  editorForm.value.clearApiKey = true;
};

const saveProfile = async (): Promise<void> => {
  if (isSavingProfile.value) return;
  editorError.value = '';
  const name = editorName.value.trim();
  if (!name || name.length > 64) {
    editorError.value = t('voice.pages.devices.editor.errors.name');
    return;
  }
  const sampleRate = editorForm.value.sampleRate;
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 48000) {
    editorError.value = t('voice.pages.devices.editor.errors.sampleRate');
    return;
  }

  const overrides: IVoiceProfilePayload['overrides'] = {
    ...(editingProfile.value?.overrides ?? {}),
  };
  if (editorOverrideTts.value) {
    const tts: IVoiceTtsOverridePayload = {
      provider: editorForm.value.provider,
      url: editorForm.value.url.trim(),
      model: editorForm.value.model.trim(),
      voice: editorForm.value.voice.trim(),
      sampleRate: Math.round(editorForm.value.sampleRate),
      output: editorForm.value.output,
    };
    if (showEditorApiKey.value) {
      if (editorForm.value.clearApiKey) {
        tts.apiKey = null;
      } else if (editorForm.value.apiKey.trim()) {
        tts.apiKey = editorForm.value.apiKey.trim();
      } else if (editorInitialApiKey.value) {
        tts.apiKey = editorInitialApiKey.value;
      } else if (editorInitialApiKeyCleared.value) {
        tts.apiKey = null;
      }
    }
    overrides.tts = tts;
  } else {
    delete overrides.tts;
  }

  const payload: IVoiceProfilePayload = { name, overrides };
  const editing = editingProfile.value;
  isSavingProfile.value = true;
  clearNotices();
  try {
    if (editing) {
      await api.put<IVoiceProfileResponse>(
        `/voice/profiles/${encodeURIComponent(editing.id)}`,
        { body: JSON.stringify(payload) },
      );
    } else {
      await api.post<IVoiceProfileResponse>(
        '/voice/profiles',
        { body: JSON.stringify(payload) },
      );
    }
    isEditorOpen.value = false;
    editingProfile.value = null;
    if (await reload()) {
      statusMessage.value = t(editing
        ? 'voice.pages.devices.messages.profileUpdated'
        : 'voice.pages.devices.messages.profileCreated');
    }
  } catch (error) {
    editorError.value = voiceDeviceErrorMessage(error, t, t('voice.pages.devices.errors.generic'));
  } finally {
    isSavingProfile.value = false;
  }
};

const requestDeleteProfile = (profile: IVoiceProfile): void => {
  profileDeleteTarget.value = profile;
  profileDeleteError.value = '';
};

const closeProfileDelete = (): void => {
  if (isDeletingProfile.value) return;
  profileDeleteTarget.value = null;
  profileDeleteError.value = '';
};

const confirmDeleteProfile = async (): Promise<void> => {
  const target = profileDeleteTarget.value;
  if (!target || isDeletingProfile.value) return;
  clearNotices();
  profileDeleteError.value = '';
  isDeletingProfile.value = true;
  try {
    await api.delete<IVoiceOkResponse>(`/voice/profiles/${encodeURIComponent(target.id)}`);
    profileDeleteTarget.value = null;
    if (await reload()) statusMessage.value = t('voice.pages.devices.messages.profileDeleted');
  } catch (error) {
    profileDeleteError.value = voiceDeviceErrorMessage(error, t, t('voice.pages.devices.errors.generic'));
  } finally {
    isDeletingProfile.value = false;
  }
};

const requestDeleteEndpoint = (endpoint: IVoiceEndpoint): void => {
  if (sessionFor(endpoint.id)) return;
  endpointDeleteTarget.value = endpoint;
  endpointDeleteError.value = '';
};

const closeEndpointDelete = (): void => {
  if (isDeletingEndpoint.value) return;
  endpointDeleteTarget.value = null;
  endpointDeleteError.value = '';
};

const confirmDeleteEndpoint = async (): Promise<void> => {
  const target = endpointDeleteTarget.value;
  if (!target || isDeletingEndpoint.value) return;
  clearNotices();
  endpointDeleteError.value = '';
  isDeletingEndpoint.value = true;
  try {
    await api.delete<IVoiceOkResponse>(`/voice/endpoints/${encodeURIComponent(target.id)}`);
    endpointDeleteTarget.value = null;
    if (await reload()) statusMessage.value = t('voice.pages.devices.messages.endpointDeleted');
  } catch (error) {
    endpointDeleteError.value = voiceDeviceErrorMessage(error, t, t('voice.pages.devices.errors.generic'));
  } finally {
    isDeletingEndpoint.value = false;
  }
};

onMounted(() => {
  void loadInitial();
});
</script>
