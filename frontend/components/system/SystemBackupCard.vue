<template>
  <VCard :title="t('system.backups')" class="h-full">
    <div class="mb-4 flex items-center gap-2">
      <VButton color="blue" :loading="isBackingUp" :disabled="isRestoring" @click="createBackup">{{ t('system.createBackup') }}</VButton>
    </div>
    <p v-if="errorMessage" role="alert" class="mb-4 text-sm text-red-600 dark:text-red-300">{{ errorMessage }}</p>
    <p v-if="!errorMessage && !backups.length" class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('system.noBackups') }}</p>
    <ul v-else-if="backups.length" class="space-y-1 text-xs text-gray-dark-25 dark:text-gray-main">
      <li
        v-for="name in backups"
        :key="name"
        class="flex items-center justify-between gap-2 border-b border-gray-light-10/60 py-1 dark:border-white/5"
      >
        <span class="min-w-0 truncate font-mono">{{ name }}</span>
        <VButton
          size="sm"
          color="gray"
          variant="outline"
          :disabled="isRestoring || isBackingUp"
          @click="openRestore(name)"
        >
          {{ t('system.restoreBackup') }}
        </VButton>
      </li>
    </ul>

    <VDialog v-if="restoreTarget" :title="t('system.restoreTitle')" size="sm" @close="closeRestore">
      <div class="space-y-4">
        <p class="text-sm leading-relaxed text-gray-dark-25 dark:text-gray-light-10">
          {{ t('system.restoreConfirm', { name: restoreTarget }) }}
        </p>
        <p v-if="restoreError" role="alert" class="text-sm text-red-600 dark:text-red-300">{{ restoreError }}</p>
      </div>
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isRestoring" @click="closeRestore">{{ t('system.cancel') }}</VButton>
        <VButton color="red" :loading="isRestoring" :disabled="isRestoring" @click="confirmRestore">
          {{ isRestoring ? t('system.restoring') : t('system.restoreApply') }}
        </VButton>
      </div>
    </VDialog>
  </VCard>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VCard, VDialog } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';

import { api } from '@/utils/helpers.ts';

const { t } = useI18n();
const toast = useToast();
const backups = ref<string[]>([]);
const isBackingUp = ref(false);
const isRestoring = ref(false);
const errorMessage = ref('');
const restoreTarget = ref<string | null>(null);
const restoreError = ref('');

const loadBackups = async () => {
  backups.value = (await api.get<{ backups: string[] }>('/system/backups')).backups;
};

const createBackup = async () => {
  isBackingUp.value = true;
  errorMessage.value = '';
  try {
    await api.post('/system/backup');
    await loadBackups();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('system.loadError');
  } finally {
    isBackingUp.value = false;
  }
};

const openRestore = (name: string) => {
  restoreTarget.value = name;
  restoreError.value = '';
};

const closeRestore = () => {
  if (isRestoring.value) return;
  restoreTarget.value = null;
  restoreError.value = '';
};

const confirmRestore = async () => {
  const name = restoreTarget.value;
  if (!name || isRestoring.value) return;
  isRestoring.value = true;
  restoreError.value = '';
  try {
    await api.post(`/system/backups/${encodeURIComponent(name)}/restore`);
    restoreTarget.value = null;
    await loadBackups().catch(() => undefined);
    toast.success(t('system.restoreDone'));
  } catch (error) {
    restoreError.value = error instanceof Error && error.message ? error.message : t('system.restoreFailed');
  } finally {
    isRestoring.value = false;
  }
};

onMounted(async () => {
  try {
    await loadBackups();
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : t('system.loadError');
  }
});
</script>
