<template>
  <VDialog :title="t('voice.pages.models.catalogDialog.title')" size="lg" @close="onClose">
    <div class="flex flex-col gap-4">
      <div
        class="inline-flex w-fit items-center gap-1 rounded-lg border border-gray-light-10/70 bg-white/40 p-1 dark:border-white/10 dark:bg-white/5"
        role="tablist"
        :aria-label="t('voice.pages.models.catalogDialog.title')"
      >
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'catalog'"
          :class="tabClass(activeTab === 'catalog')"
          @click="activeTab = 'catalog'"
        >
          {{ t('voice.pages.models.catalogDialog.catalog') }}
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'custom'"
          :class="tabClass(activeTab === 'custom')"
          @click="activeTab = 'custom'"
        >
          {{ t('voice.pages.models.catalogDialog.custom') }}
        </button>
      </div>

      <template v-if="activeTab === 'catalog'">
        <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.settings.loading') }}
        </p>
        <VAlert v-else-if="loadError" variant="error" :title="loadError" />
        <template v-else>
          <VAlert v-if="actionError" variant="error" :title="actionError" />
          <VCard v-if="!catalogEntries.length" variant="outline" padding="lg">
            <p class="text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.models.catalog.empty') }}</p>
          </VCard>
          <VCard v-else variant="outline" padding="none" class="max-h-96 overflow-y-auto">
            <div class="divide-y divide-gray-light-10/70 dark:divide-white/10">
              <div v-for="entry in catalogEntries" :key="entry.id" class="flex flex-col gap-2 px-4 py-3">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <h3 class="text-sm font-semibold text-gray-dark-40 dark:text-white">{{ entry.name }}</h3>
                      <span v-if="isEntryInstalled(entry)" :class="badgeClass('success')">
                        {{ t('voice.pages.models.catalog.installed') }}
                      </span>
                      <span
                        v-if="entry.price !== 'free'"
                        :class="badgeClass(entry.price === 'paid' ? 'warning' : 'neutral')"
                      >
                        {{ priceLabel(entry.price) }}
                      </span>
                      <span
                        v-if="entry.license.commercial !== 'yes'"
                        :class="badgeClass(commercialTone(entry.license.commercial))"
                      >
                        {{ commercialLabel(entry.license.commercial) }}
                      </span>
                    </div>
                    <p class="mt-1 line-clamp-2 text-xs text-gray-dark-30 dark:text-gray-light-10">
                      {{ entry.description }}
                    </p>
                    <div
                      class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-dark-30 dark:text-gray-light-10"
                    >
                      <span v-if="entry.sizeBytes">{{ formatBytes(entry.sizeBytes) }}</span>
                      <span>{{ entry.languages.join(', ') }}</span>
                      <a
                        v-if="entry.license.url"
                        :href="entry.license.url"
                        target="_blank"
                        rel="noopener noreferrer"
                        class="text-cyan-main hover:underline"
                      >
                        {{ entry.license.name }}
                      </a>
                      <span v-else>{{ entry.license.name }}</span>
                    </div>
                    <p
                      v-if="entry.source.type === 'external'"
                      class="mt-1 text-xs text-gray-dark-30 dark:text-gray-light-10"
                    >
                      {{
                        entry.purchaseUrl
                          ? t('voice.pages.models.catalog.externalByolHint')
                          : t('voice.pages.models.catalog.externalHint')
                      }}
                    </p>
                  </div>

                  <div class="flex shrink-0 items-center">
                    <template v-if="!isEntryInstalled(entry)">
                      <VButton
                        v-if="getCatalogModelAction(entry) === 'external' && entry.purchaseUrl"
                        :href="entry.purchaseUrl"
                        target="_blank"
                        rel="noopener noreferrer"
                        size="sm"
                        variant="outline"
                        color="blue"
                      >
                        <VIcon name="external" class="size-4" />
                        {{ t('voice.pages.models.catalog.buy') }}
                      </VButton>
                      <VButton
                        v-else-if="getCatalogModelAction(entry) === 'external'"
                        size="sm"
                        variant="outline"
                        color="gray"
                        @click="activeTab = 'custom'"
                      >
                        <VIcon name="add" class="size-4" />
                        {{ t('voice.pages.models.catalog.addOwn') }}
                      </VButton>
                      <VButton
                        v-else
                        color="blue"
                        size="sm"
                        :loading="Boolean(runningOperationForEntry(entry))"
                        :disabled="Boolean(runningOperationForEntry(entry))"
                        @click="onCatalogAction(entry)"
                      >
                        <VIcon name="download" class="size-4" />
                        {{ catalogActionLabel(entry) }}
                      </VButton>
                    </template>
                  </div>
                </div>

                <VAlert
                  v-if="failedOperationForEntry(entry)"
                  variant="error"
                  :title="operationErrorMessage(failedOperationForEntry(entry))"
                />
              </div>
            </div>
          </VCard>
        </template>
      </template>

      <div v-else class="flex flex-col gap-4">
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <VSelect
            v-if="addSource !== 'ollama'"
            :model-value="addEngineLabel"
            :items="addEngineOptions"
            :label="t('voice.pages.models.add.engine')"
            hide-message
            :disabled="addBusy"
            @change="onAddEngineChange"
          />
          <VSelect
            :model-value="addSourceLabel"
            :items="addSourceOptions"
            :label="t('voice.pages.models.add.sourceLabel')"
            hide-message
            :disabled="addBusy"
            @change="onAddSourceSelect"
          />
          <template v-if="addSource !== 'ollama'">
            <VTextField
              v-model="addId"
              :label="t('voice.pages.models.add.id')"
              :placeholder="t('voice.pages.models.add.idPlaceholder')"
              hide-message
              :disabled="addBusy"
            />
            <VTextField
              v-model="addName"
              :label="t('voice.pages.models.add.name')"
              :placeholder="t('voice.pages.models.add.namePlaceholder')"
              hide-message
              :disabled="addBusy"
            />
          </template>

          <template v-if="addSource === 'file'">
            <div class="flex flex-col gap-2 sm:col-span-2">
              <label
                class="text-xs font-medium text-gray-dark-30 dark:text-gray-light-10"
                for="voice-model-picker-file"
              >
                {{ t('voice.pages.models.add.fileLabel') }}
              </label>
              <input
                id="voice-model-picker-file"
                ref="fileInput"
                type="file"
                class="block w-full cursor-pointer rounded-lg border border-gray-light-10/80 bg-white/40 px-4 py-2 text-sm text-gray-dark-40 file:mr-4 file:rounded-md file:border-0 file:bg-cyan-main/10 file:px-3 file:py-1 file:text-sm file:font-medium file:text-cyan-main dark:border-white/10 dark:bg-white/5 dark:text-white"
                accept=".tar.gz,.tgz,.tar,.tar.bz2,.zip,.gguf"
                :disabled="addBusy"
                @change="onFileChange"
              />
              <p v-if="addFile" class="text-xs text-gray-dark-40 dark:text-gray-light-10">
                {{ t('voice.pages.models.add.fileSelected', { name: addFile.name, size: formatBytes(addFile.size) }) }}
              </p>
            </div>
          </template>

          <template v-else-if="addSource === 'url'">
            <VTextField
              v-model="addUrl"
              class="sm:col-span-2"
              :label="t('voice.pages.models.add.urlLabel')"
              :placeholder="t('voice.pages.models.add.urlPlaceholder')"
              hide-message
              :disabled="addBusy"
            />
            <VTextField
              v-model="addToken"
              class="sm:col-span-2"
              type="password"
              :label="t('voice.pages.models.add.tokenLabel')"
              :placeholder="t('voice.pages.models.add.tokenPlaceholder')"
              hide-message
              :disabled="addBusy"
            />
          </template>

          <template v-else-if="addSource === 'path'">
            <VTextField
              v-model="addPath"
              class="sm:col-span-2"
              :label="t('voice.pages.models.add.pathLabel')"
              :placeholder="t('voice.pages.models.add.pathPlaceholder')"
              hide-message
              :disabled="addBusy"
            />
            <VTextField
              v-model="addLicenseName"
              class="sm:col-span-2"
              :label="t('voice.pages.models.add.licenseNameLabel')"
              :placeholder="t('voice.pages.models.add.licenseNamePlaceholder')"
              hide-message
              :disabled="addBusy"
            />
          </template>

          <template v-else>
            <VTextField
              v-model="addOllama"
              class="sm:col-span-2"
              :label="t('voice.pages.models.add.ollamaLabel')"
              :placeholder="t('voice.pages.models.add.ollamaPlaceholder')"
              hide-message
              :disabled="addBusy"
            />
          </template>
        </div>

        <div v-if="uploadState" class="flex flex-col gap-1" role="status" aria-live="polite">
          <div class="h-2 w-full overflow-hidden rounded-full bg-gray-light-30/60 dark:bg-white/10">
            <!-- Dynamic width reflects the XHR upload progress. -->
            <div
              class="h-full rounded-full bg-cyan-main transition-all"
              :style="{ width: `${uploadState.percent ?? 0}%` }"
            ></div>
          </div>
          <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">
            {{
              uploadState.percent !== undefined
                ? t('voice.pages.models.add.uploadProgress', {
                    percent: uploadState.percent,
                    received: formatBytes(uploadState.loaded),
                    total: formatBytes(uploadState.total ?? 0),
                  })
                : t('voice.pages.models.add.uploadProgressUnknown', { received: formatBytes(uploadState.loaded) })
            }}
          </p>
        </div>

        <div v-if="addSource !== 'ollama'" class="flex items-center gap-2">
          <VCheckbox :model-value="addRights" :disabled="addBusy" @update:model-value="addRights = $event" />
          <span class="text-sm text-gray-dark-40 dark:text-white">
            {{ t('voice.pages.models.add.rights') }}
          </span>
        </div>

        <VAlert v-if="addError" variant="error" :title="addError" />
        <VAlert v-if="addSuccess" variant="success" :title="addSuccess" />

        <div class="flex flex-wrap items-center justify-end gap-2">
          <VButton variant="outline" color="gray" :disabled="addBusy" @click="onClose">
            {{ t('voice.pages.models.actions.cancel') }}
          </VButton>
          <VButton color="blue" :loading="addBusy" :disabled="addBusy" @click="submitAddForm">
            <VIcon v-if="!addBusy" name="add" class="size-4" />
            {{
              addBusy
                ? addSource === 'file'
                  ? t('voice.pages.models.add.uploading')
                  : t('voice.pages.models.add.submitting')
                : t('voice.pages.models.add.submit')
            }}
          </VButton>
        </div>
      </div>
    </div>

    <VDialog
      v-if="licenseTarget"
      :title="t('voice.pages.models.licenseDialog.title')"
      size="md"
      @close="closeLicenseDialog"
    >
      <div class="flex flex-col gap-4">
        <p class="text-sm leading-relaxed text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.pages.models.licenseDialog.intro', { name: licenseTarget.name }) }}
        </p>
        <div class="flex flex-col gap-1">
          <p class="text-xs font-medium text-gray-dark-30 dark:text-gray-light-10">
            {{ t('voice.pages.models.licenseDialog.licenseLabel') }}
          </p>
          <p class="text-sm font-semibold text-gray-dark-40 dark:text-white">{{ licenseTarget.license.name }}</p>
          <p v-if="licenseTarget.license.notes" class="text-xs text-gray-dark-30 dark:text-gray-light-10">
            {{ t('voice.pages.models.licenseDialog.notesLabel') }}: {{ licenseTarget.license.notes }}
          </p>
          <VButton
            v-if="licenseTarget.license.url"
            :href="licenseTarget.license.url"
            target="_blank"
            rel="noopener noreferrer"
            size="sm"
            variant="outline"
            color="gray"
            class="mt-2 self-start"
          >
            <VIcon name="external" class="size-4" />
            {{ t('voice.pages.models.licenseDialog.openLink') }}
          </VButton>
        </div>
        <div class="flex items-center gap-2">
          <VCheckbox
            :model-value="licenseAccepted"
            :disabled="licenseInstalling"
            @update:model-value="licenseAccepted = $event"
          />
          <span class="text-sm text-gray-dark-40 dark:text-white">
            {{ t('voice.pages.models.licenseDialog.accept') }}
          </span>
        </div>
        <VAlert v-if="licenseError" variant="error" :title="licenseError" />
      </div>
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="licenseInstalling" @click="closeLicenseDialog">
          {{ t('voice.pages.models.licenseDialog.cancel') }}
        </VButton>
        <VButton
          color="blue"
          :loading="licenseInstalling"
          :disabled="licenseInstalling || !licenseAccepted"
          @click="confirmLicenseInstall"
        >
          {{ t('voice.pages.models.licenseDialog.confirm') }}
        </VButton>
      </div>
    </VDialog>
  </VDialog>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VCheckbox, VDialog, VSelect, VTextField, VIcon } from 'vuesp-components/components';

import { useModelProgressStore } from '@/stores/ModelProgressStore';
import { api, ApiError } from '@/utils/helpers.ts';
import { uploadVoiceModelFile } from '@/utils/voiceModelsUpload.ts';
import {
  VOICE_MODEL_SOURCE_MODES,
  catalogEntryTargetIds,
  defaultVoiceEngineForKind,
  findLatestFailedOperation,
  findRunningOperation,
  formatBytes,
  getCatalogModelAction,
  isCatalogModelInstalled,
  uploadProgressPercent,
  voiceCommercialLabelKey,
  voiceEngineLabelKey,
  voiceEngineValuesForKind,
  voiceKindLabelKey,
  voiceModelErrorKey,
  voicePriceLabelKey,
  voiceSourceModeLabelKey,
} from '@/utils/voiceModels.ts';
import type {
  IVoiceModelCatalogEntry,
  IVoiceModelInstalled,
  IVoiceModelLicense,
  IVoiceModelOperation,
  TVoiceModelEngine,
  TVoiceModelPrice,
} from '@root/shared/voiceModels.ts';
import type { IVoiceSelectOption } from '@/types/voice.ts';
import type {
  IVoiceModelImportRequest,
  IVoiceModelInstallUrlRequest,
  IVoiceModelOperationResponse,
  IVoiceModelsOverviewResponse,
  IVoiceModelUploadProgress,
  TVoiceModelSourceMode,
} from '@/types/voiceModels.ts';
import type { IVoiceModelInstallDialogEmits, IVoiceModelInstallDialogProps } from './VoiceModelInstallDialog.types.ts';

type TBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

const props = defineProps<IVoiceModelInstallDialogProps>();
const emit = defineEmits<IVoiceModelInstallDialogEmits>();

const { t } = useI18n();
const progressStore = useModelProgressStore();

const activeTab = ref<'catalog' | 'custom'>('catalog');
const isLoading = ref(true);
const loadError = ref('');
const actionError = ref('');
const catalogEntries = ref<IVoiceModelCatalogEntry[]>([]);
const installedModels = ref<IVoiceModelInstalled[]>([]);
const operations = ref<IVoiceModelOperation[]>([]);

const licenseTarget = ref<IVoiceModelCatalogEntry | null>(null);
const licenseAccepted = ref(false);
const licenseError = ref('');
const licenseInstalling = ref(false);

const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const addEngine = ref<TVoiceModelEngine>(defaultVoiceEngineForKind(props.kind));
const addSource = ref<TVoiceModelSourceMode>('file');
const addId = ref('');
const addName = ref('');
const addFile = ref<File | null>(null);
const addUrl = ref('');
const addToken = ref('');
const addPath = ref('');
const addOllama = ref('');
const addLicenseName = ref('');
const addRights = ref(false);
const addBusy = ref(false);
const addError = ref('');
const addSuccess = ref('');
const uploadState = ref<{ loaded: number; total?: number; percent?: number } | null>(null);

const kindLabel = (): string => t(voiceKindLabelKey(props.kind));
const engineLabel = (engine: TVoiceModelEngine): string => t(voiceEngineLabelKey(engine));
const priceLabel = (price: TVoiceModelPrice): string => t(voicePriceLabelKey(price));
const commercialLabel = (commercial: IVoiceModelLicense['commercial']): string =>
  t(voiceCommercialLabelKey(commercial));

const badgeClass = (tone: TBadgeTone): string => {
  switch (tone) {
    case 'accent':
      return 'rounded-full bg-cyan-main/10 px-2 py-1 text-xs font-medium text-cyan-main';
    case 'success':
      return 'rounded-full bg-emerald-500/15 px-2 py-1 text-xs font-medium text-emerald-600 dark:text-emerald-400';
    case 'warning':
      return 'rounded-full bg-amber-100 px-2 py-1 text-xs font-medium text-amber-700 dark:bg-amber-950/50 dark:text-amber-300';
    case 'danger':
      return 'rounded-full bg-red-500/15 px-2 py-1 text-xs font-medium text-red-600 dark:text-red-300';
    default:
      return 'rounded-full bg-gray-light-30/60 px-2 py-1 text-xs font-medium text-gray-dark-30 dark:bg-white/10 dark:text-gray-light-10';
  }
};

const tabClass = (active: boolean): string =>
  active
    ? 'rounded-md bg-cyan-main px-3 py-1 text-sm font-medium text-white'
    : 'rounded-md px-3 py-1 text-sm font-medium text-gray-dark-30 transition hover:bg-gray-light-30/60 dark:text-gray-light-10 dark:hover:bg-white/10';

const commercialTone = (commercial: IVoiceModelLicense['commercial']): TBadgeTone => {
  if (commercial === 'yes') return 'success';
  if (commercial === 'no') return 'danger';
  return 'warning';
};

const sourceModes = computed<TVoiceModelSourceMode[]>(() =>
  props.kind === 'llm' ? [...VOICE_MODEL_SOURCE_MODES] : VOICE_MODEL_SOURCE_MODES.filter((mode) => mode !== 'ollama')
);

const addEngineOptions = computed<IVoiceSelectOption[]>(() =>
  voiceEngineValuesForKind(props.kind).map((engine) => ({
    name: engineLabel(engine),
    value: engine,
  }))
);

const addEngineLabel = computed(
  () => addEngineOptions.value.find((item) => item.value === addEngine.value)?.name ?? ''
);

const addSourceOptions = computed<IVoiceSelectOption[]>(() =>
  sourceModes.value.map((mode) => ({
    name: t(voiceSourceModeLabelKey(mode)),
    value: mode,
  }))
);

const addSourceLabel = computed(
  () => addSourceOptions.value.find((item) => item.value === addSource.value)?.name ?? ''
);

const errorMessage = (error: unknown, fallbackKey: string): string => {
  if (error instanceof ApiError) {
    const key = error.code ? voiceModelErrorKey(error.code) : undefined;
    if (key) return t(key);
    if (error.status === 413) return t('voice.pages.models.errors.uploadTooLarge');
    if (error.message) return error.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return t(fallbackKey);
};

const operationErrorMessage = (operation: IVoiceModelOperation | undefined): string => {
  if (!operation) return t('voice.pages.models.errors.requestFailed');
  return operation.error || t('voice.pages.models.operations.failed', { name: operation.targetId ?? operation.id });
};

const fetchOverview = async (): Promise<void> => {
  try {
    const response = await api.get<IVoiceModelsOverviewResponse>('/voice/models/');
    catalogEntries.value = response.catalog.entries.filter((entry) => entry.kind === props.kind);
    installedModels.value = response.installed.filter((item) => item.kind === props.kind);
    operations.value = response.operations;
    loadError.value = '';
  } catch (error) {
    loadError.value = errorMessage(error, 'voice.pages.models.loadFailed');
  } finally {
    isLoading.value = false;
  }
};

const isEntryInstalled = (entry: IVoiceModelCatalogEntry): boolean =>
  isCatalogModelInstalled(entry, installedModels.value);

const runningOperationForEntry = (entry: IVoiceModelCatalogEntry): IVoiceModelOperation | undefined =>
  findRunningOperation(operations.value, catalogEntryTargetIds(entry));

const failedOperationForEntry = (entry: IVoiceModelCatalogEntry): IVoiceModelOperation | undefined =>
  findLatestFailedOperation(operations.value, catalogEntryTargetIds(entry));

const catalogActionLabel = (entry: IVoiceModelCatalogEntry): string => {
  const action = getCatalogModelAction(entry);
  const running = Boolean(runningOperationForEntry(entry));
  if (action === 'pull') {
    return running ? t('voice.pages.models.catalog.pulling') : t('voice.pages.models.catalog.pull');
  }
  return running ? t('voice.pages.models.catalog.installing') : t('voice.pages.models.catalog.install');
};

const started = (operation: IVoiceModelOperation, label: string): void => {
  progressStore.trackOperation(operation, label);
  emit('started');
};

const openLicenseDialog = (entry: IVoiceModelCatalogEntry): void => {
  licenseTarget.value = entry;
  licenseAccepted.value = false;
  licenseError.value = '';
};

const closeLicenseDialog = (): void => {
  if (licenseInstalling.value) return;
  licenseTarget.value = null;
  licenseAccepted.value = false;
  licenseError.value = '';
};

const startCatalogInstall = async (entry: IVoiceModelCatalogEntry, acceptLicense: boolean): Promise<void> => {
  actionError.value = '';
  try {
    const response = await api.post<IVoiceModelOperationResponse>('/voice/models/install', {
      body: JSON.stringify({
        id: entry.id,
        ...(acceptLicense ? { acceptLicense: true } : {}),
      }),
    });
    started(response.operation, entry.name);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'LICENSE_ACCEPTANCE_REQUIRED') {
      openLicenseDialog(entry);
      return;
    }
    if (error instanceof ApiError && error.code === 'ALREADY_INSTALLED') {
      actionError.value = t('voice.pages.models.errors.alreadyInstalled');
      await fetchOverview();
      return;
    }
    actionError.value = errorMessage(error, 'voice.pages.models.errors.requestFailed');
  }
};

const pullOllamaModel = async (model: string, label: string): Promise<void> => {
  actionError.value = '';
  try {
    const response = await api.post<IVoiceModelOperationResponse>('/voice/models/ollama/pull', {
      body: JSON.stringify({ model }),
    });
    started(response.operation, label);
  } catch (error) {
    actionError.value = errorMessage(error, 'voice.pages.models.errors.requestFailed');
  }
};

const onCatalogAction = async (entry: IVoiceModelCatalogEntry): Promise<void> => {
  if (isEntryInstalled(entry)) return;
  const action = getCatalogModelAction(entry);
  if (action === 'pull') {
    if (entry.source.type !== 'ollama') return;
    await pullOllamaModel(entry.source.model, entry.name);
    return;
  }
  if (action !== 'install') return;
  if (entry.license.requiresAcceptance) {
    openLicenseDialog(entry);
    return;
  }
  await startCatalogInstall(entry, false);
};

const confirmLicenseInstall = async (): Promise<void> => {
  const target = licenseTarget.value;
  if (!target || !licenseAccepted.value) return;
  licenseInstalling.value = true;
  licenseError.value = '';
  try {
    const response = await api.post<IVoiceModelOperationResponse>('/voice/models/install', {
      body: JSON.stringify({ id: target.id, acceptLicense: true }),
    });
    licenseTarget.value = null;
    licenseAccepted.value = false;
    started(response.operation, target.name);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'LICENSE_ACCEPTANCE_REQUIRED') {
      licenseError.value = t('voice.pages.models.errors.licenseRequired');
    } else {
      licenseError.value = errorMessage(error, 'voice.pages.models.errors.requestFailed');
    }
  } finally {
    licenseInstalling.value = false;
  }
};

const onAddEngineChange = (item: IVoiceSelectOption): void => {
  const engine = item.value as TVoiceModelEngine;
  if (voiceEngineValuesForKind(props.kind).includes(engine)) {
    addEngine.value = engine;
  }
};

const onSourceChange = (mode: TVoiceModelSourceMode): void => {
  addSource.value = mode;
  addError.value = '';
  if (mode === 'ollama') {
    addEngine.value = 'ollama';
  }
};

const onAddSourceSelect = (item: IVoiceSelectOption): void => {
  const mode = item.value as TVoiceModelSourceMode;
  if (mode === 'file' || mode === 'url' || mode === 'path' || mode === 'ollama') {
    onSourceChange(mode);
  }
};

const onFileChange = (event: Event): void => {
  const input = event.target as HTMLInputElement;
  addFile.value = input.files?.[0] ?? null;
  addError.value = '';
};

const resetAddForm = (): void => {
  addId.value = '';
  addName.value = '';
  addFile.value = null;
  addUrl.value = '';
  addToken.value = '';
  addPath.value = '';
  addOllama.value = '';
  addLicenseName.value = '';
  addRights.value = false;
  uploadState.value = null;
  if (fileInput.value) fileInput.value.value = '';
};

const validateAddForm = (): string | undefined => {
  if (addSource.value === 'ollama') {
    return addOllama.value.trim() ? undefined : t('voice.pages.models.add.errors.ollamaRequired');
  }
  if (!addRights.value) return t('voice.pages.models.add.errors.rightsRequired');
  if (addSource.value === 'file' && !addFile.value) {
    return t('voice.pages.models.add.errors.fileRequired');
  }
  if (addSource.value === 'url' && !addUrl.value.trim()) {
    return t('voice.pages.models.add.errors.urlRequired');
  }
  if (addSource.value === 'path' && !addPath.value.trim()) {
    return t('voice.pages.models.add.errors.pathRequired');
  }
  return undefined;
};

const customLabel = (): string => addName.value.trim() || addId.value.trim() || addOllama.value.trim() || kindLabel();

const submitAddForm = async (): Promise<void> => {
  addError.value = '';
  addSuccess.value = '';
  const validationError = validateAddForm();
  if (validationError) {
    addError.value = validationError;
    return;
  }
  addBusy.value = true;
  try {
    if (addSource.value === 'file') {
      const file = addFile.value!;
      uploadState.value = {
        loaded: 0,
        ...(file.size > 0 ? { total: file.size, percent: 0 } : {}),
      };
      try {
        const result = await uploadVoiceModelFile(
          file,
          {
            kind: props.kind,
            engine: addEngine.value,
            filename: file.name,
            ...(addId.value.trim() ? { id: addId.value.trim() } : {}),
            ...(addName.value.trim() ? { name: addName.value.trim() } : {}),
            acceptLicense: true,
          },
          (progress: IVoiceModelUploadProgress) => {
            const percent = uploadProgressPercent(progress);
            uploadState.value = {
              loaded: progress.loaded,
              ...(progress.total !== undefined ? { total: progress.total } : {}),
              ...(percent !== undefined ? { percent } : {}),
            };
          }
        );
        const label = addName.value.trim() || result.installed.name || file.name;
        resetAddForm();
        started(result.operation, label);
      } finally {
        uploadState.value = null;
      }
      return;
    }

    if (addSource.value === 'url') {
      const input: IVoiceModelInstallUrlRequest = {
        url: addUrl.value.trim(),
        kind: props.kind,
        engine: addEngine.value,
        acceptLicense: true,
        ...(addId.value.trim() ? { id: addId.value.trim() } : {}),
        ...(addName.value.trim() ? { name: addName.value.trim() } : {}),
        ...(addToken.value.trim() ? { token: addToken.value.trim() } : {}),
      };
      const response = await api.post<IVoiceModelOperationResponse>('/voice/models/install-url', {
        body: JSON.stringify(input),
      });
      addSuccess.value = t('voice.pages.models.add.started');
      const label = customLabel();
      resetAddForm();
      started(response.operation, label);
      return;
    }

    if (addSource.value === 'path') {
      const input: IVoiceModelImportRequest = {
        path: addPath.value.trim(),
        kind: props.kind,
        engine: addEngine.value,
        acceptLicense: true,
        ...(addId.value.trim() ? { id: addId.value.trim() } : {}),
        ...(addName.value.trim() ? { name: addName.value.trim() } : {}),
        ...(addLicenseName.value.trim() ? { licenseName: addLicenseName.value.trim() } : {}),
      };
      const response = await api.post<IVoiceModelOperationResponse>('/voice/models/import', {
        body: JSON.stringify(input),
      });
      addSuccess.value = t('voice.pages.models.add.started');
      const label = customLabel();
      resetAddForm();
      started(response.operation, label);
      return;
    }

    const response = await api.post<IVoiceModelOperationResponse>('/voice/models/ollama/pull', {
      body: JSON.stringify({ model: addOllama.value.trim() }),
    });
    addSuccess.value = t('voice.pages.models.add.started');
    const label = customLabel();
    resetAddForm();
    started(response.operation, label);
  } catch (error) {
    addError.value = errorMessage(
      error,
      addSource.value === 'file'
        ? 'voice.pages.models.add.errors.uploadFailed'
        : 'voice.pages.models.add.errors.requestFailed'
    );
    if (error instanceof ApiError && error.code === 'ALREADY_INSTALLED') {
      await fetchOverview();
    }
  } finally {
    addBusy.value = false;
    uploadState.value = null;
  }
};

const onClose = (): void => {
  if (addBusy.value || licenseInstalling.value) return;
  emit('close');
};

onMounted(() => {
  void fetchOverview();
});

watch(
  () => props.kind,
  () => {
    activeTab.value = 'catalog';
    addEngine.value = defaultVoiceEngineForKind(props.kind);
    isLoading.value = true;
    void fetchOverview();
  }
);
</script>
