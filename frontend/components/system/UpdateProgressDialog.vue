<template>
  <VDialog :title="dialogTitle" size="md" :hidden-closer="isLocked" @close="onDialogClose">
    <div class="space-y-4">
      <p v-if="stage === 'confirm'" class="text-sm leading-relaxed text-gray-dark-25 dark:text-gray-light-10">
        {{ confirmMessage }}
      </p>

      <template v-else>
        <div class="flex items-start gap-3" role="status" aria-live="polite">
          <VLoader v-if="isLocked" size="md" class="mt-1 shrink-0 text-cyan-main" />
          <span
            v-else-if="stage === 'done'"
            class="grid size-10 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-500 dark:text-emerald-400"
          >
            <VIcon name="check" class="size-5" />
          </span>
          <span
            v-else
            class="grid size-10 shrink-0 place-items-center rounded-full bg-red-500/15 text-red-500 dark:text-red-300"
          >
            <VIcon name="noti" class="size-5" />
          </span>
          <p class="min-w-0 pt-1 text-sm leading-relaxed text-gray-dark-40 dark:text-gray-light-10">{{ statusText }}</p>
        </div>

        <ol v-if="isStepsVisible" class="space-y-2">
          <li v-for="(step, index) in steps" :key="step.key" class="flex items-center gap-2">
            <span
              v-if="isStepDone(index)"
              class="grid size-5 shrink-0 place-items-center rounded-full bg-emerald-500/15 text-emerald-500 dark:text-emerald-400"
            >
              <VIcon name="check" class="size-3" />
            </span>
            <VLoader v-else-if="isStepCurrent(index)" size="sm" class="shrink-0 text-cyan-main" />
            <span v-else class="size-5 shrink-0 rounded-full border border-gray-light-10 dark:border-white/15"></span>
            <span class="text-sm" :class="stepClass(index)">{{ step.label }}</span>
          </li>
        </ol>
      </template>
    </div>

    <div class="mt-5 flex flex-wrap justify-end gap-2">
      <template v-if="stage === 'confirm'">
        <VButton variant="outline" color="gray" @click="onCancel">{{ t('common.cancel') }}</VButton>
        <VButton color="blue" @click="onConfirm">{{ t('system.updateProgress.confirmAction') }}</VButton>
      </template>
      <template v-else-if="stage === 'error'">
        <VButton variant="outline" color="gray" @click="onClose">{{ t('system.updateProgress.close') }}</VButton>
        <VButton color="blue" @click="onConfirm">{{ t('system.updateProgress.retry') }}</VButton>
      </template>
      <template v-else-if="stage === 'done'">
        <VButton variant="outline" color="gray" @click="onClose">{{ t('system.updateProgress.close') }}</VButton>
        <VButton color="blue" @click="onReload">{{ t('system.updateProgress.reload') }}</VButton>
      </template>
    </div>
  </VDialog>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VDialog, VIcon, VLoader } from 'vuesp-components/components';

import type {
  IUpdateProgressDialogEmits,
  IUpdateProgressDialogProps,
  IUpdateProgressStepItem,
  TUpdateProgressStep,
} from './UpdateProgressDialog.types.ts';

const { stage, version = '', error = '' } = defineProps<IUpdateProgressDialogProps>();
const emit = defineEmits<IUpdateProgressDialogEmits>();
const { t } = useI18n();

const STEP_KEYS: readonly TUpdateProgressStep[] = ['preparing', 'installing', 'restarting', 'done'];

const isLocked = computed(
  () => stage === 'preparing' || stage === 'installing' || stage === 'restarting',
);

const isStepsVisible = computed(
  () => isLocked.value || stage === 'done',
);

const dialogTitle = computed(() => t(`system.updateProgress.stageTitles.${stage}`));

const confirmMessage = computed(() =>
  version
    ? t('system.updateProgress.confirmText', { version })
    : t('system.updateProgress.confirmTextNoVersion'),
);

const statusText = computed(() => {
  if (stage === 'preparing') return t('system.updateProgress.preparing');
  if (stage === 'installing') {
    return version
      ? t('system.updateProgress.installing', { version })
      : t('system.updateProgress.installingNoVersion');
  }
  if (stage === 'restarting') return t('system.updateProgress.restarting');
  if (stage === 'done') {
    return version
      ? t('system.updateProgress.done', { version })
      : t('system.updateProgress.doneNoVersion');
  }
  if (stage === 'error') return error || t('system.updateProgress.errorFallback');
  return '';
});

const steps = computed<IUpdateProgressStepItem[]>(() =>
  STEP_KEYS.map(key => ({
    key,
    label: t(`system.updateProgress.steps.${key}`),
  })),
);

const currentStepIndex = computed<number>(() => {
  if (stage === 'preparing') return 0;
  if (stage === 'installing') return 1;
  if (stage === 'restarting') return 2;
  if (stage === 'done') return 3;
  return -1;
});

const isStepDone = (index: number): boolean => stage === 'done' || (currentStepIndex.value >= 0 && index < currentStepIndex.value);

const isStepCurrent = (index: number): boolean => isLocked.value && index === currentStepIndex.value;

const stepClass = (index: number): string => {
  if (isStepDone(index)) return 'text-gray-dark-40 dark:text-white';
  if (isStepCurrent(index)) return 'font-medium text-cyan-main';
  return 'text-gray-dark-25 dark:text-gray-main';
};

const onConfirm = (): void => emit('confirm');
const onCancel = (): void => emit('cancel');
const onClose = (): void => emit('close');
const onReload = (): void => emit('reload');

const onDialogClose = (): void => {
  if (isLocked.value) return;
  if (stage === 'confirm') {
    emit('cancel');
    return;
  }
  emit('close');
};
</script>
