<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1>{{ t('voice.pages.models.title') }}</h1>
        <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.pages.models.subtitle') }}
        </p>
      </div>
      <VButton
        type="icon"
        size="sm"
        variant="outline"
        color="gray"
        :loading="isRefreshing"
        :disabled="isRefreshing"
        :title="t('voice.pages.models.refresh')"
        :aria-label="t('voice.pages.models.refresh')"
        @click="refreshAll"
      >
        <VIcon name="refresh" class="size-4" />
      </VButton>
    </div>

    <p v-if="isLoading" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.settings.loading') }}
    </p>

    <VAlert v-else-if="loadError" variant="error" :title="loadError" />

    <div v-else class="flex flex-col gap-4">
      <VAlert v-if="actionError" variant="error" :title="actionError" />
      <VAlert v-if="actionMessage" variant="success" :title="actionMessage" />

      <VCard v-if="system" variant="glass" padding="lg">
        <div
          class="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs"
          :title="t('voice.pages.models.system.modelsDirTitle', { path: system.modelsDir })"
        >
          <div v-if="systemCpuText" class="flex items-center gap-2">
            <span class="font-medium text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.models.system.cpu') }}</span>
            <span class="text-gray-dark-40 dark:text-white">{{ systemCpuText }}</span>
          </div>
          <div v-if="system.memoryTotalBytes > 0" class="flex items-center gap-2">
            <span class="font-medium text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.models.system.memory') }}</span>
            <span class="text-gray-dark-40 dark:text-white">
              {{ t('voice.pages.models.system.memoryValue', { free: formatBytes(system.memoryFreeBytes), total: formatBytes(system.memoryTotalBytes) }) }}
            </span>
          </div>
          <div class="flex items-center gap-2">
            <span class="font-medium text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.models.system.gpu') }}</span>
            <span class="text-gray-dark-40 dark:text-white">{{ systemGpusText }}</span>
          </div>
          <div v-if="typeof system.diskTotalBytes === 'number' && system.diskTotalBytes > 0" class="flex items-center gap-2">
            <span class="font-medium text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.models.system.disk') }}</span>
            <span class="text-gray-dark-40 dark:text-white">
              {{ t('voice.pages.models.system.diskValue', { free: formatBytes(system.diskFreeBytes), total: formatBytes(system.diskTotalBytes) }) }}
            </span>
          </div>
          <div class="flex items-center gap-2" :title="system.ollama.error || system.ollama.url">
            <span class="font-medium text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.pages.models.system.ollama') }}</span>
            <span
              class="inline-block size-2 rounded-full"
              :class="ollamaOk ? 'bg-emerald-500' : 'bg-red-500'"
            ></span>
            <span :class="ollamaOk ? 'text-emerald-600 dark:text-emerald-300' : 'text-red-600 dark:text-red-300'">
              {{ ollamaOk ? t('voice.pages.models.system.ollamaOk') : t('voice.pages.models.system.ollamaError') }}
            </span>
            <router-link
              v-if="!ollamaOk"
              to="/voice/llm/"
              class="font-medium text-cyan-main hover:underline"
            >
              {{ t('voice.pages.models.system.openLlm') }}
            </router-link>
          </div>
        </div>
      </VCard>

      <VCard variant="glass" padding="lg">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">
            {{ t('voice.pages.models.sections.installed') }}
          </h2>
          <div
            class="inline-flex items-center gap-1 rounded-lg border border-gray-light-10/70 bg-white/40 p-1 dark:border-white/10 dark:bg-white/5"
            role="tablist"
            :aria-label="t('voice.pages.models.tabs.label')"
          >
            <button
              v-for="tab in installedTabs"
              :key="`installed-${tab.kind}`"
              type="button"
              role="tab"
              :aria-selected="installedKind === tab.kind"
              :class="tabClass(installedKind === tab.kind)"
              @click="installedKind = tab.kind"
            >
              {{ tab.label }}
              <span class="ml-1 text-xs opacity-80">{{ tab.count }}</span>
            </button>
          </div>
        </div>

        <VCard variant="outline" padding="none" class="mt-4">
          <p v-if="!visibleInstalled.length" class="px-4 py-3 text-sm text-gray-dark-30 dark:text-gray-light-10">
            {{ installedModels.length ? t('voice.pages.models.installed.filterEmpty') : t('voice.pages.models.installed.empty') }}
          </p>
          <div v-else class="divide-y divide-gray-light-10/70 dark:divide-white/10" role="tabpanel">
            <div
              v-for="item in visibleInstalled"
              :key="item.id"
              class="flex items-center justify-between gap-3 px-4 py-3"
            >
              <div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span class="text-sm font-medium text-gray-dark-40 dark:text-white">{{ item.name }}</span>
                <span v-if="item.base" :class="badgeClass('accent')">{{ t('voice.pages.models.installed.base') }}</span>
                <span class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ engineLabel(item.engine) }}</span>
                <span class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ formatBytes(item.sizeBytes) }}</span>
                <span v-if="item.licenseName" class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ item.licenseName }}</span>
              </div>
              <VButton
                v-if="!item.base"
                type="icon"
                size="sm"
                variant="outline"
                color="red"
                :title="t('voice.pages.models.installed.delete')"
                :aria-label="t('voice.pages.models.installed.delete')"
                @click="requestDelete(item)"
              >
                <VIcon name="trash" class="size-4" />
              </VButton>
            </div>
          </div>
        </VCard>
      </VCard>

      <VCard variant="glass" padding="lg">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">
            {{ t('voice.pages.models.sections.catalog') }}
          </h2>
          <div
            class="inline-flex items-center gap-1 rounded-lg border border-gray-light-10/70 bg-white/40 p-1 dark:border-white/10 dark:bg-white/5"
            role="tablist"
            :aria-label="t('voice.pages.models.tabs.label')"
          >
            <button
              v-for="tab in catalogTabs"
              :key="`catalog-${tab.kind}`"
              type="button"
              role="tab"
              :aria-selected="catalogKind === tab.kind"
              :class="tabClass(catalogKind === tab.kind)"
              @click="catalogKind = tab.kind"
            >
              {{ tab.label }}
              <span class="ml-1 text-xs opacity-80">{{ tab.count }}</span>
            </button>
          </div>
        </div>

        <VCard variant="outline" padding="none" class="mt-4">
          <p v-if="!visibleCatalog.length" class="px-4 py-3 text-sm text-gray-dark-30 dark:text-gray-light-10">
            {{ t('voice.pages.models.catalog.empty') }}
          </p>
          <div v-else class="divide-y divide-gray-light-10/70 dark:divide-white/10" role="tabpanel">
            <div
              v-for="entry in visibleCatalog"
              :key="entry.id"
              class="flex flex-col gap-2 px-4 py-3"
            >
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
                  <div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-dark-30 dark:text-gray-light-10">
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
                    {{ entry.purchaseUrl ? t('voice.pages.models.catalog.externalByolHint') : t('voice.pages.models.catalog.externalHint') }}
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
                      <VIcon name="external" class="mr-1 size-4" />
                      {{ t('voice.pages.models.catalog.buy') }}
                    </VButton>
                    <VButton
                      v-else-if="getCatalogModelAction(entry) === 'external'"
                      size="sm"
                      variant="outline"
                      color="gray"
                      @click="scrollToAddForm"
                    >
                      <VIcon name="add" class="mr-1 size-4" />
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
                      <VIcon name="download" class="mr-1 size-4" />
                      {{ catalogActionLabel(entry) }}
                    </VButton>
                  </template>
                </div>
              </div>

              <div
                v-if="runningOperationForEntry(entry)"
                class="flex flex-col gap-1"
                role="status"
                aria-live="polite"
              >
                <div
                  class="h-2 w-full overflow-hidden rounded-full bg-gray-light-30/60 dark:bg-white/10"
                  role="progressbar"
                  :aria-valuemin="0"
                  :aria-valuemax="100"
                  :aria-valuenow="operationPercentValue(runningOperationForEntry(entry))"
                >
                  <!-- Dynamic width is a runtime progress value and cannot be expressed with static Tailwind classes. -->
                  <div
                    class="h-full rounded-full bg-cyan-main transition-all"
                    :style="operationWidth(runningOperationForEntry(entry))"
                  ></div>
                </div>
                <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                  {{ operationDetails(runningOperationForEntry(entry)) }}
                </p>
              </div>

              <VAlert
                v-if="failedOperationForEntry(entry)"
                variant="error"
                :title="operationErrorMessage(failedOperationForEntry(entry))"
              />
            </div>
          </div>
        </VCard>
      </VCard>

      <section id="voice-model-add" ref="addFormRef" class="scroll-mt-4">
        <VCard variant="glass" padding="lg">
          <div class="flex flex-col gap-4">
            <h2 class="text-lg font-semibold text-gray-dark-40 dark:text-white">
              {{ t('voice.pages.models.sections.add') }}
            </h2>

            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <VSelect
                v-if="addSource !== 'ollama'"
                :model-value="addKindLabel"
                :items="addKindOptions"
                :label="t('voice.pages.models.add.kind')"
                hide-message
                :disabled="addBusy"
                @change="onAddKindChange"
              />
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
                  <label class="text-xs font-medium text-gray-dark-30 dark:text-gray-light-10" for="voice-model-file">
                    {{ t('voice.pages.models.add.fileLabel') }}
                  </label>
                  <input
                    id="voice-model-file"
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

            <p v-if="addHintText" class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ addHintText }}</p>

            <div v-if="uploadState" class="flex flex-col gap-1" role="status" aria-live="polite">
              <div class="h-2 w-full overflow-hidden rounded-full bg-gray-light-30/60 dark:bg-white/10">
                <!-- Dynamic width reflects the XHR upload progress. -->
                <div
                  class="h-full rounded-full bg-cyan-main transition-all"
                  :style="{ width: `${uploadState.percent ?? 0}%` }"
                ></div>
              </div>
              <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">
                {{ uploadState.percent !== undefined
                  ? t('voice.pages.models.add.uploadProgress', {
                    percent: uploadState.percent,
                    received: formatBytes(uploadState.loaded),
                    total: formatBytes(uploadState.total ?? 0),
                  })
                  : t('voice.pages.models.add.uploadProgressUnknown', { received: formatBytes(uploadState.loaded) }) }}
              </p>
            </div>

            <div
              v-if="activeFormOperation && activeFormOperation.status === 'running'"
              class="flex flex-col gap-1"
              role="status"
              aria-live="polite"
            >
              <div
                class="h-2 w-full overflow-hidden rounded-full bg-gray-light-30/60 dark:bg-white/10"
                role="progressbar"
                :aria-valuemin="0"
                :aria-valuemax="100"
                :aria-valuenow="operationPercentValue(activeFormOperation)"
              >
                <!-- Dynamic width reflects the current operation progress. -->
                <div
                  class="h-full rounded-full bg-cyan-main transition-all"
                  :style="operationWidth(activeFormOperation)"
                ></div>
              </div>
              <p class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ operationDetails(activeFormOperation) }}</p>
            </div>

            <div v-if="addSource !== 'ollama'" class="flex items-center gap-2">
              <VCheckbox
                :model-value="addRights"
                :disabled="addBusy"
                @update:model-value="addRights = $event"
              />
              <span class="text-sm text-gray-dark-40 dark:text-white">
                {{ t('voice.pages.models.add.rights') }}
              </span>
            </div>

            <VAlert v-if="addError" variant="error" :title="addError" />
            <VAlert v-if="addSuccess" variant="success" :title="addSuccess" />

            <div class="flex flex-wrap items-center gap-2">
              <VButton color="blue" :loading="addBusy" :disabled="addBusy" @click="submitAddForm">
                <VIcon v-if="!addBusy" name="add" class="mr-1 size-4" />
                {{ addBusy
                  ? (addSource === 'file' ? t('voice.pages.models.add.uploading') : t('voice.pages.models.add.submitting'))
                  : t('voice.pages.models.add.submit') }}
              </VButton>
            </div>
          </div>
        </VCard>
      </section>
    </div>

    <VDialog v-if="deleteTarget" :title="t('voice.pages.models.installed.deleteTitle')" size="sm" @close="closeDelete">
      <p class="text-sm leading-relaxed text-gray-dark-30 dark:text-gray-light-10">
        {{ t('voice.pages.models.installed.deleteConfirm', { name: deleteTarget.name }) }}
      </p>
      <VAlert v-if="deleteError" variant="error" :title="deleteError" class="mt-4" />
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isDeleting" @click="closeDelete">
          {{ t('voice.pages.models.actions.cancel') }}
        </VButton>
        <VButton color="red" :loading="isDeleting" :disabled="isDeleting" @click="confirmDelete">
          {{ t('voice.pages.models.actions.delete') }}
        </VButton>
      </div>
    </VDialog>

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
            <VIcon name="external" class="mr-1 size-4" />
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
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue';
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

import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { api, ApiError } from '@/utils/helpers.ts';
import {
  VOICE_MODEL_KINDS,
  VOICE_MODEL_SOURCE_MODES,
  catalogEntryTargetIds,
  defaultVoiceEngineForKind,
  findLatestFailedOperation,
  findRunningOperation,
  formatBytes,
  getCatalogModelAction,
  groupModelsByKind,
  isCatalogModelInstalled,
  operationPercent,
  resolveVoiceEngineForKind,
  uploadProgressPercent,
  voiceCommercialLabelKey,
  voiceEngineLabelKey,
  voiceEngineValuesForKind,
  voiceKindLabelKey,
  voiceModelErrorKey,
  voicePriceLabelKey,
  voiceSourceModeLabelKey,
} from '@/utils/voiceModels.ts';
import { uploadVoiceModelFile } from '@/utils/voiceModelsUpload.ts';
import type {
  IVoiceModelCatalogEntry,
  IVoiceModelInstalled,
  IVoiceModelLicense,
  IVoiceModelOperation,
  TVoiceModelEngine,
  TVoiceModelKind,
  TVoiceModelPrice,
} from '@root/shared/voiceModels.ts';
import type { IVoiceSelectOption } from '@/types/voice.ts';
import type {
  IVoiceModelDeleteResponse,
  IVoiceModelImportRequest,
  IVoiceModelInstallUrlRequest,
  IVoiceModelOperationResponse,
  IVoiceModelsCatalogResponse,
  IVoiceModelsOverviewResponse,
  IVoiceModelUploadProgress,
  TVoiceModelSourceMode,
} from '@/types/voiceModels.ts';

type TBadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

interface IKindTab {
  kind: TVoiceModelKind;
  label: string;
  count: number;
}

const { t } = useI18n();

const overview = ref<IVoiceModelsOverviewResponse | null>(null);
const isLoading = ref(true);
const isRefreshing = ref(false);
const loadError = ref('');
const actionError = ref('');
const actionMessage = ref('');

const installedKind = ref<TVoiceModelKind>('asr');
const catalogKind = ref<TVoiceModelKind>('asr');

const operations = ref<IVoiceModelOperation[]>([]);
let pollTimer: ReturnType<typeof setTimeout> | undefined;
let disposed = false;

const deleteTarget = ref<IVoiceModelInstalled | null>(null);
const deleteError = ref('');
const isDeleting = ref(false);

const licenseTarget = ref<IVoiceModelCatalogEntry | null>(null);
const licenseAccepted = ref(false);
const licenseError = ref('');
const licenseInstalling = ref(false);

const addFormRef = useTemplateRef<HTMLElement>('addFormRef');
const fileInput = useTemplateRef<HTMLInputElement>('fileInput');
const addKind = ref<TVoiceModelKind>('asr');
const addEngine = ref<TVoiceModelEngine>(defaultVoiceEngineForKind('asr'));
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
const formOperationId = ref<string | null>(null);

const kindLabel = (kind: TVoiceModelKind): string => t(voiceKindLabelKey(kind));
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

const tabClass = (active: boolean): string => (active
  ? 'rounded-md bg-cyan-main px-3 py-1 text-sm font-medium text-white'
  : 'rounded-md px-3 py-1 text-sm font-medium text-gray-dark-30 transition hover:bg-gray-light-30/60 dark:text-gray-light-10 dark:hover:bg-white/10');

const commercialTone = (commercial: IVoiceModelLicense['commercial']): TBadgeTone => {
  if (commercial === 'yes') return 'success';
  if (commercial === 'no') return 'danger';
  return 'warning';
};

const installedModels = computed(() => overview.value?.installed ?? []);
const catalogEntries = computed(() => overview.value?.catalog.entries ?? []);
const system = computed(() => overview.value?.system ?? null);
const ollamaOk = computed(() => system.value?.ollama.ok === true);

const installedGroups = computed(() => groupModelsByKind(installedModels.value));
const catalogGroups = computed(() => groupModelsByKind(catalogEntries.value));
const visibleInstalled = computed(() => installedGroups.value[installedKind.value]);
const visibleCatalog = computed(() => catalogGroups.value[catalogKind.value]);

const installedTabs = computed<IKindTab[]>(() =>
  VOICE_MODEL_KINDS.map(kind => ({
    kind,
    label: kindLabel(kind),
    count: installedGroups.value[kind].length,
  })));

const catalogTabs = computed<IKindTab[]>(() =>
  VOICE_MODEL_KINDS.map(kind => ({
    kind,
    label: kindLabel(kind),
    count: catalogGroups.value[kind].length,
  })));

const systemCpuText = computed(() => {
  const value = system.value;
  if (!value) return '';
  const cpu = value.cpu?.trim() ?? '';
  const cores = value.cores > 0 ? t('voice.pages.models.system.coresValue', { count: value.cores }) : '';
  return [cpu, cores].filter(Boolean).join(' · ');
});

const systemGpusText = computed(() => {
  const gpus = system.value?.gpus ?? [];
  if (!gpus.length) return t('voice.pages.models.system.noGpu');
  return gpus
    .map(gpu => (typeof gpu.memoryMb === 'number' && gpu.memoryMb > 0
      ? `${gpu.name} (${formatBytes(gpu.memoryMb * 1024 * 1024)})`
      : gpu.name))
    .join(', ');
});

const addKindOptions = computed<IVoiceSelectOption[]>(() =>
  VOICE_MODEL_KINDS.map(kind => ({
    name: kindLabel(kind),
    value: kind,
  })));

const addKindLabel = computed(() =>
  addKindOptions.value.find(item => item.value === addKind.value)?.name ?? '');

const addEngineOptions = computed<IVoiceSelectOption[]>(() =>
  voiceEngineValuesForKind(addKind.value).map(engine => ({
    name: engineLabel(engine),
    value: engine,
  })));

const addEngineLabel = computed(() =>
  addEngineOptions.value.find(item => item.value === addEngine.value)?.name ?? '');

const addSourceOptions = computed<IVoiceSelectOption[]>(() =>
  VOICE_MODEL_SOURCE_MODES.map(mode => ({
    name: t(voiceSourceModeLabelKey(mode)),
    value: mode,
  })));

const addSourceLabel = computed(() =>
  addSourceOptions.value.find(item => item.value === addSource.value)?.name ?? '');

const addHintText = computed(() => {
  if (addSource.value === 'ollama') return t('voice.pages.models.add.hints.ollama');
  if (addKind.value === 'llm') {
    return addEngine.value === 'ollama'
      ? t('voice.pages.models.add.hints.llmOllama')
      : t('voice.pages.models.add.hints.llamaCpp');
  }
  if (addSource.value === 'file') return t('voice.pages.models.add.hints.file');
  if (addSource.value === 'url') return t('voice.pages.models.add.hints.url');
  return t('voice.pages.models.add.hints.path');
});

const activeFormOperation = computed(() => {
  if (!formOperationId.value) return undefined;
  return operations.value.find(operation => operation.id === formOperationId.value);
});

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

const operationDetails = (operation: IVoiceModelOperation | undefined): string => {
  if (!operation) return '';
  const parts: string[] = [];
  if (operation.phase) parts.push(t('voice.pages.models.operations.phase', { phase: operation.phase }));
  const percent = operationPercent(operation);
  if (percent !== undefined) parts.push(t('voice.pages.models.operations.progress', { percent }));
  if (operation.receivedBytes !== undefined) {
    parts.push(
      operation.totalBytes && operation.totalBytes > 0
        ? t('voice.pages.models.operations.bytes', {
          received: formatBytes(operation.receivedBytes),
          total: formatBytes(operation.totalBytes),
        })
        : formatBytes(operation.receivedBytes),
    );
  } else if (operation.message) {
    parts.push(operation.message);
  }
  return parts.join(' · ');
};

const operationPercentValue = (operation: IVoiceModelOperation | undefined): number =>
  (operation ? operationPercent(operation) : undefined) ?? 0;

const operationWidth = (operation: IVoiceModelOperation | undefined): Record<string, string> => ({
  width: `${operationPercentValue(operation)}%`,
});

const sortOperations = (list: IVoiceModelOperation[]): IVoiceModelOperation[] =>
  [...list].sort((left, right) => right.startedAt - left.startedAt);

const updateOperationInList = (operation: IVoiceModelOperation): void => {
  const index = operations.value.findIndex(item => item.id === operation.id);
  if (index >= 0) operations.value[index] = operation;
  else operations.value.push(operation);
  operations.value = sortOperations(operations.value);
};

const schedulePoll = (): void => {
  if (disposed || pollTimer) return;
  if (!operations.value.some(operation => operation.status === 'running')) return;
  pollTimer = setTimeout(() => {
    pollTimer = undefined;
    void pollOperations();
  }, 700);
};

const trackOperation = (operation: IVoiceModelOperation): void => {
  updateOperationInList(operation);
  schedulePoll();
};

const mergeServerOperations = (serverOperations: IVoiceModelOperation[]): void => {
  const known = new Set(operations.value.map(operation => operation.id));
  let changed = false;
  for (const operation of serverOperations) {
    if (!known.has(operation.id)) {
      operations.value.push(operation);
      changed = true;
    }
  }
  if (changed) operations.value = sortOperations(operations.value);
  schedulePoll();
};

const applyOverview = (response: IVoiceModelsOverviewResponse): void => {
  overview.value = response;
  mergeServerOperations(response.operations);
};

const fetchOverview = async (): Promise<void> => {
  const response = await api.get<IVoiceModelsOverviewResponse>('/voice/models/');
  applyOverview(response);
  loadError.value = '';
};

const loadModels = async (silent = false): Promise<void> => {
  if (!silent) isLoading.value = true;
  try {
    await fetchOverview();
  } catch (error) {
    const message = errorMessage(error, 'voice.pages.models.loadFailed');
    if (silent) actionError.value = message;
    else loadError.value = message;
  } finally {
    if (!silent) isLoading.value = false;
  }
};

const pollOperations = async (): Promise<void> => {
  if (disposed) return;
  const running = operations.value.filter(operation => operation.status === 'running');
  if (!running.length) return;
  let finishedAny = false;
  await Promise.all(running.map(async operation => {
    try {
      const latest = await api.get<IVoiceModelOperation>(
        `/voice/models/operations/${encodeURIComponent(operation.id)}`,
      );
      updateOperationInList(latest);
      if (latest.status !== 'running') {
        finishedAny = true;
        const name = latest.targetId ?? latest.id;
        const isFormOperation = latest.id === formOperationId.value;
        if (latest.status === 'error') {
          const message = latest.error || t('voice.pages.models.operations.failed', { name });
          actionError.value = message;
          actionMessage.value = '';
          if (isFormOperation) addError.value = latest.error || t('voice.pages.models.errors.requestFailed');
        } else if (isFormOperation) {
          actionError.value = '';
          addError.value = '';
          addSuccess.value = t('voice.pages.models.add.done');
        } else {
          actionError.value = '';
          actionMessage.value = t('voice.pages.models.operations.done', { name });
        }
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        const index = operations.value.findIndex(item => item.id === operation.id);
        if (index >= 0) {
          operations.value[index] = {
            ...operations.value[index]!,
            status: 'error',
            finishedAt: Date.now(),
            error: error.message,
          };
        }
        if (operation.id === formOperationId.value) addError.value = error.message;
        finishedAny = true;
      }
    }
  }));
  if (finishedAny && !disposed) await loadModels(true);
  schedulePoll();
};

const refreshAll = async (): Promise<void> => {
  if (isRefreshing.value) return;
  isRefreshing.value = true;
  actionError.value = '';
  try {
    await api.post<IVoiceModelsCatalogResponse>('/voice/models/catalog/refresh');
  } catch (error) {
    actionError.value = errorMessage(error, 'voice.pages.models.catalogRefreshFailed');
  }
  try {
    await fetchOverview();
  } catch (error) {
    actionError.value = errorMessage(error, 'voice.pages.models.loadFailed');
  } finally {
    isRefreshing.value = false;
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

const startCatalogInstall = async (
  entry: IVoiceModelCatalogEntry,
  acceptLicense: boolean,
): Promise<void> => {
  actionError.value = '';
  try {
    const response = await api.post<IVoiceModelOperationResponse>('/voice/models/install', {
      body: JSON.stringify({
        id: entry.id,
        ...(acceptLicense ? { acceptLicense: true } : {}),
      }),
    });
    trackOperation(response.operation);
    actionMessage.value = t('voice.pages.models.catalog.started', { name: entry.name });
  } catch (error) {
    if (error instanceof ApiError && error.code === 'LICENSE_ACCEPTANCE_REQUIRED') {
      openLicenseDialog(entry);
      return;
    }
    if (error instanceof ApiError && error.code === 'ALREADY_INSTALLED') {
      actionError.value = t('voice.pages.models.errors.alreadyInstalled');
      await loadModels(true);
      return;
    }
    actionError.value = errorMessage(error, 'voice.pages.models.errors.requestFailed');
  }
};

const pullOllamaModel = async (model: string): Promise<void> => {
  actionError.value = '';
  try {
    const response = await api.post<IVoiceModelOperationResponse>('/voice/models/ollama/pull', {
      body: JSON.stringify({ model }),
    });
    trackOperation(response.operation);
    actionMessage.value = t('voice.pages.models.catalog.started', { name: model });
  } catch (error) {
    actionError.value = errorMessage(error, 'voice.pages.models.errors.requestFailed');
  }
};

const onCatalogAction = async (entry: IVoiceModelCatalogEntry): Promise<void> => {
  if (isEntryInstalled(entry)) return;
  const action = getCatalogModelAction(entry);
  if (action === 'pull') {
    if (entry.source.type !== 'ollama') return;
    await pullOllamaModel(entry.source.model);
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
    trackOperation(response.operation);
    actionError.value = '';
    actionMessage.value = t('voice.pages.models.catalog.started', { name: target.name });
    licenseTarget.value = null;
    licenseAccepted.value = false;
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

const requestDelete = (model: IVoiceModelInstalled): void => {
  deleteTarget.value = model;
  deleteError.value = '';
};

const closeDelete = (): void => {
  if (isDeleting.value) return;
  deleteTarget.value = null;
  deleteError.value = '';
};

const confirmDelete = async (): Promise<void> => {
  const target = deleteTarget.value;
  if (!target) return;
  isDeleting.value = true;
  deleteError.value = '';
  try {
    await api.delete<IVoiceModelDeleteResponse>(`/voice/models/${encodeURIComponent(target.id)}`);
    deleteTarget.value = null;
    actionError.value = '';
    actionMessage.value = t('voice.pages.models.installed.deleted');
    await loadModels(true);
  } catch (error) {
    deleteError.value = errorMessage(error, 'voice.pages.models.installed.deleteFailed');
  } finally {
    isDeleting.value = false;
  }
};

const scrollToAddForm = async (): Promise<void> => {
  await nextTick();
  const section = addFormRef.value;
  if (!section) return;
  section.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const input = section.querySelector<HTMLInputElement>('input');
  input?.focus({ preventScroll: true });
};

const onAddKindChange = (item: IVoiceSelectOption): void => {
  const value = item.value;
  if (value !== 'asr' && value !== 'tts' && value !== 'llm') return;
  addKind.value = value;
  addEngine.value = resolveVoiceEngineForKind(value, addEngine.value);
};

const onAddEngineChange = (item: IVoiceSelectOption): void => {
  const engine = item.value as TVoiceModelEngine;
  if (voiceEngineValuesForKind(addKind.value).includes(engine)) {
    addEngine.value = engine;
  }
};

const onSourceChange = (mode: TVoiceModelSourceMode): void => {
  addSource.value = mode;
  addError.value = '';
  if (mode === 'ollama') {
    addKind.value = 'llm';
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

const addLlmResultMessage = (installed: IVoiceModelInstalled): string => {
  if (installed.kind !== 'llm') return t('voice.pages.models.add.done');
  const hint = installed.engine === 'llama.cpp'
    ? t('voice.pages.models.add.llamaHint')
    : t('voice.pages.models.add.ollamaGgufHint');
  return installed.path
    ? t('voice.pages.models.add.resultWithPath', { hint, path: installed.path })
    : hint;
};

const submitAddForm = async (): Promise<void> => {
  addError.value = '';
  addSuccess.value = '';
  actionError.value = '';
  formOperationId.value = null;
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
        const result = await uploadVoiceModelFile(file, {
          kind: addKind.value,
          engine: addEngine.value,
          filename: file.name,
          ...(addId.value.trim() ? { id: addId.value.trim() } : {}),
          ...(addName.value.trim() ? { name: addName.value.trim() } : {}),
          acceptLicense: true,
        }, (progress: IVoiceModelUploadProgress) => {
          const percent = uploadProgressPercent(progress);
          uploadState.value = {
            loaded: progress.loaded,
            ...(progress.total !== undefined ? { total: progress.total } : {}),
            ...(percent !== undefined ? { percent } : {}),
          };
        });
        trackOperation(result.operation);
        addSuccess.value = addLlmResultMessage(result.installed);
        resetAddForm();
        await loadModels(true);
      } finally {
        uploadState.value = null;
      }
      return;
    }

    if (addSource.value === 'url') {
      const input: IVoiceModelInstallUrlRequest = {
        url: addUrl.value.trim(),
        kind: addKind.value,
        engine: addEngine.value,
        acceptLicense: true,
        ...(addId.value.trim() ? { id: addId.value.trim() } : {}),
        ...(addName.value.trim() ? { name: addName.value.trim() } : {}),
        ...(addToken.value.trim() ? { token: addToken.value.trim() } : {}),
      };
      const response = await api.post<IVoiceModelOperationResponse>('/voice/models/install-url', {
        body: JSON.stringify(input),
      });
      formOperationId.value = response.operation.id;
      trackOperation(response.operation);
      addSuccess.value = t('voice.pages.models.add.started');
      resetAddForm();
      await loadModels(true);
      return;
    }

    if (addSource.value === 'path') {
      const input: IVoiceModelImportRequest = {
        path: addPath.value.trim(),
        kind: addKind.value,
        engine: addEngine.value,
        acceptLicense: true,
        ...(addId.value.trim() ? { id: addId.value.trim() } : {}),
        ...(addName.value.trim() ? { name: addName.value.trim() } : {}),
        ...(addLicenseName.value.trim() ? { licenseName: addLicenseName.value.trim() } : {}),
      };
      const response = await api.post<IVoiceModelOperationResponse>('/voice/models/import', {
        body: JSON.stringify(input),
      });
      formOperationId.value = response.operation.id;
      trackOperation(response.operation);
      addSuccess.value = t('voice.pages.models.add.started');
      resetAddForm();
      await loadModels(true);
      return;
    }

    const response = await api.post<IVoiceModelOperationResponse>('/voice/models/ollama/pull', {
      body: JSON.stringify({ model: addOllama.value.trim() }),
    });
    formOperationId.value = response.operation.id;
    trackOperation(response.operation);
    addSuccess.value = t('voice.pages.models.add.started');
    resetAddForm();
    await loadModels(true);
  } catch (error) {
    addError.value = errorMessage(
      error,
      addSource.value === 'file'
        ? 'voice.pages.models.add.errors.uploadFailed'
        : 'voice.pages.models.add.errors.requestFailed',
    );
    if (error instanceof ApiError && error.code === 'ALREADY_INSTALLED') {
      await loadModels(true);
    }
  } finally {
    addBusy.value = false;
    uploadState.value = null;
  }
};

onMounted(() => {
  void loadModels();
});

onBeforeUnmount(() => {
  disposed = true;
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = undefined;
  }
});
</script>
