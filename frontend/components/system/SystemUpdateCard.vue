<template>
  <div class="h-full">
    <VCard :title="t('system.update')" class="h-full">
      <p v-if="loadError" role="alert" class="mb-4 text-sm text-red-600 dark:text-red-300">{{ loadError }}</p>
      <template v-else-if="updateStatus">
        <div class="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-gray-dark-25 dark:text-gray-main">
          <span>{{ t('system.installedVersion') }}: <span class="font-mono text-gray-dark-40 dark:text-white">{{ updateStatus.current ?? '—' }}</span></span>
          <span v-if="updateStatus.state">{{ t('system.updateState') }}: <span class="uppercase">{{ updateStatus.state.status }}</span></span>
        </div>

        <p v-if="!updateStatus.enabled" class="text-sm text-gray-dark-25 dark:text-gray-main">{{ t('system.updateNotConfigured') }}</p>
        <template v-else>
          <div class="flex flex-wrap items-center gap-2">
            <VButton color="gray" variant="outline" :loading="isCheckingUpdate" :disabled="isUpdating || isCheckingUpdate" @click="checkUpdate">{{ t('system.checkUpdate') }}</VButton>
            <VButton v-if="updateStatus.selfUpdate" color="blue" :disabled="isUpdating || !updateCheck?.available" :loading="isUpdating" @click="applyUpdate">{{ t('system.applyUpdate') }}</VButton>
            <VButton v-else-if="updateStatus.canInstall" color="blue" :disabled="isUpdating || !updateCheck?.available" :loading="isUpdating" @click="applyUpdate">{{ t('system.installUpdate') }}</VButton>
            <VButton v-if="updateCheck?.available && !updateStatus.selfUpdate && updateCheck.manifest?.url" :color="updateStatus.canInstall ? 'gray' : 'blue'" :variant="updateStatus.canInstall ? 'outline' : 'solid'" :href="updateCheck.manifest.url" target="_blank" rel="noopener">{{ t('system.downloadUpdate') }}</VButton>
            <VButton color="gray" variant="outline" :disabled="isUpdating || !updateStatus.selfUpdate || updateStatus.releases.length < 2" :loading="isUpdating" @click="rollbackUpdate">{{ t('system.rollback') }}</VButton>
          </div>
          <p v-if="updateMessage" class="mt-4 text-sm text-gray-dark-25 dark:text-gray-main">{{ updateMessage }}</p>
          <p v-if="!updateStatus.selfUpdate && !updateStatus.desktop" class="mt-2 text-xs text-gray-dark-25 dark:text-gray-main">{{ t('system.selfUpdateDisabled') }}</p>
          <p v-if="updateStatus.desktop && !updateStatus.selfUpdate && !updateStatus.canInstall && updateCheck?.available" class="mt-2 text-xs text-gray-dark-25 dark:text-gray-main">{{ t('system.desktopUpdateHint', { version: updateCheck.manifest?.appVersion ?? '' }) }}</p>
        </template>
      </template>
    </VCard>

    <UpdateProgressDialog
      v-if="isUpdateDialogOpen"
      :stage="updateStage"
      :version="updateTargetVersion"
      :error="updateDialogError"
      @confirm="onUpdateConfirm"
      @cancel="onUpdateCancel"
      @close="onUpdateClose"
      @reload="onUpdateReload"
    />
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { VButton, VCard } from 'vuesp-components/components';

import UpdateProgressDialog from '@/components/system/UpdateProgressDialog.vue';
import type { TUpdateProgressStage } from '@/components/system/UpdateProgressDialog.types.ts';
import { api } from '@/utils/helpers.ts';

interface IUpdateStateInfo { status: string; fromVersion: string; toVersion: string; at: number; error?: string }
interface IUpdateStatusInfo {
  enabled: boolean;
  current: string | null;
  releases: string[];
  state: IUpdateStateInfo | null;
  manifestSource?: string;
  selfUpdate: boolean;
  desktop?: boolean;
  canInstall?: boolean;
}
interface IUpdateCheckInfo {
  available: boolean;
  reason?: string;
  manifest?: { appVersion: string; url?: string; notesUrl?: string; sha256?: string };
  verification?: { ok: boolean; error?: string };
}
interface IUpdateApplyResult {
  status?: string;
  version?: string;
  installed?: boolean;
  restartRequired?: boolean;
}

const UPDATE_POLL_INTERVAL_MS = 600;
const UPDATE_TIMEOUT_MS = 45_000;
const UPDATE_RECONNECT_GRACE_MS = 7_000;
const UPDATE_RELOAD_SELF_MS = 1_800;
const UPDATE_RELOAD_DESKTOP_MS = 3_000;

const { t } = useI18n();
const updateStatus = ref<IUpdateStatusInfo | null>(null);
const updateCheck = ref<IUpdateCheckInfo | null>(null);
const updateMessage = ref('');
const isCheckingUpdate = ref(false);
const isUpdating = ref(false);
const loadError = ref('');
const isUpdateDialogOpen = ref(false);
const updateStage = ref<TUpdateProgressStage>('confirm');
const updateTargetVersion = ref('');
const updateDialogError = ref('');

let updateRunId = 0;
let updateStartedAt = 0;
let updatePollTimer: ReturnType<typeof setTimeout> | null = null;
let updateTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
let updateReloadTimer: ReturnType<typeof setTimeout> | null = null;
let updateHadConnectionLoss = false;
let updateReconnectAt = 0;

const loadUpdateStatus = async (): Promise<void> => {
  try {
    updateStatus.value = await api.get<IUpdateStatusInfo>('/system/update');
    loadError.value = '';
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : t('system.loadError');
  }
};

const checkUpdate = async () => {
  isCheckingUpdate.value = true;
  updateMessage.value = '';
  try {
    const result = await api.post<IUpdateCheckInfo>('/system/update/check');
    updateCheck.value = result;
    updateMessage.value = result.available
      ? t('system.updateAvailable', { version: result.manifest?.appVersion ?? '' })
      : result.reason ?? t('system.updateUpToDate');
  } catch (error) {
    updateMessage.value = error instanceof Error ? error.message : t('system.loadError');
  } finally {
    isCheckingUpdate.value = false;
  }
};

const applyUpdate = (): void => {
  if (isUpdating.value) return;
  updateTargetVersion.value = updateCheck.value?.manifest?.appVersion ?? '';
  updateDialogError.value = '';
  updateStage.value = 'confirm';
  isUpdateDialogOpen.value = true;
};

const clearUpdatePollTimer = (): void => {
  if (updatePollTimer !== null) {
    clearTimeout(updatePollTimer);
    updatePollTimer = null;
  }
};

const clearUpdateTimeoutTimer = (): void => {
  if (updateTimeoutTimer !== null) {
    clearTimeout(updateTimeoutTimer);
    updateTimeoutTimer = null;
  }
};

const clearUpdateReloadTimer = (): void => {
  if (updateReloadTimer !== null) {
    clearTimeout(updateReloadTimer);
    updateReloadTimer = null;
  }
};

const clearUpdateTimers = (): void => {
  clearUpdatePollTimer();
  clearUpdateTimeoutTimer();
};

const updateErrorMessage = (error: unknown, fallback: string): string => {
  if (error instanceof Error) {
    const message = error.message.trim();
    if (!message) return fallback;
    if (/^(failed to fetch|conflict)$/i.test(message) || /\b409$/.test(message)) return fallback;
    return message;
  }
  return fallback;
};

const isUpdateActiveStage = (stage: TUpdateProgressStage): boolean =>
  stage === 'preparing' || stage === 'installing' || stage === 'restarting';

const isStateFromCurrentRun = (state: IUpdateStateInfo | null): boolean => {
  if (!state) return false;
  if (updateTargetVersion.value && state.toVersion !== updateTargetVersion.value) return false;
  if (typeof state.at === 'number' && state.at < updateStartedAt) return false;
  return true;
};

const stageFromState = (state: IUpdateStateInfo | null): TUpdateProgressStage => {
  if (!state) return 'preparing';
  if (state.status === 'migrating') return 'installing';
  if (state.status === 'starting') return 'restarting';
  if (state.status === 'done') return 'restarting';
  return 'preparing';
};

const failUpdate = (message: string, runId?: number): void => {
  if (runId !== undefined && runId !== updateRunId) return;
  updateRunId += 1;
  clearUpdateTimers();
  updateStage.value = 'error';
  updateDialogError.value = message || t('system.updateProgress.errorFallback');
  isUpdating.value = false;
};

const completeUpdate = (runId: number, reloadDelayMs: number): void => {
  if (runId !== updateRunId) return;
  updateRunId += 1;
  clearUpdateTimers();
  clearUpdateReloadTimer();
  updateStage.value = 'done';
  isUpdating.value = false;
  updateReloadTimer = setTimeout(() => {
    updateReloadTimer = null;
    window.location.reload();
  }, reloadDelayMs);
};

const scheduleUpdatePoll = (runId: number): void => {
  if (runId !== updateRunId) return;
  clearUpdatePollTimer();
  updatePollTimer = setTimeout(() => {
    updatePollTimer = null;
    void pollUpdateStatus(runId);
  }, UPDATE_POLL_INTERVAL_MS);
};

const handleUpdateStatus = (status: IUpdateStatusInfo, runId: number): void => {
  if (runId !== updateRunId) return;
  updateStatus.value = status;

  const target = updateTargetVersion.value;
  const current = status.current;
  const state = status.state;
  const relevantState = isStateFromCurrentRun(state) ? state : null;
  const isOldState = Boolean(state) && !relevantState;

  if (relevantState && (relevantState.status === 'failed' || relevantState.status === 'rolled_back')) {
    const fallback = t(
      relevantState.status === 'rolled_back'
        ? 'system.updateProgress.errors.rolledBack'
        : 'system.updateProgress.errors.failed',
    );
    failUpdate(relevantState.error || fallback, runId);
    return;
  }

  if (current === target && (relevantState?.status === 'done' || !state || isOldState)) {
    completeUpdate(runId, UPDATE_RELOAD_SELF_MS);
    return;
  }

  if (updateHadConnectionLoss && current !== target) {
    if (updateReconnectAt === 0) updateReconnectAt = Date.now();
    if (Date.now() - updateReconnectAt > UPDATE_RECONNECT_GRACE_MS) {
      failUpdate(relevantState?.error || t('system.updateProgress.errors.reverted'), runId);
      return;
    }
  } else if (current === target) {
    updateReconnectAt = 0;
  }

  const nextStage = relevantState
    ? stageFromState(relevantState)
    : updateHadConnectionLoss && current !== target
      ? 'restarting'
      : 'preparing';
  if (updateStage.value !== nextStage) updateStage.value = nextStage;
};

const pollUpdateStatus = async (runId: number): Promise<void> => {
  if (runId !== updateRunId) return;
  try {
    const status = await api.get<IUpdateStatusInfo>('/system/update');
    if (runId !== updateRunId) return;
    handleUpdateStatus(status, runId);
    if (runId !== updateRunId) return;
    if (isUpdateActiveStage(updateStage.value)) scheduleUpdatePoll(runId);
  } catch {
    if (runId !== updateRunId) return;
    updateHadConnectionLoss = true;
    updateReconnectAt = 0;
    if (updateStage.value !== 'restarting') updateStage.value = 'restarting';
    scheduleUpdatePoll(runId);
  }
};

const startUpdateTimeout = (runId: number): void => {
  clearUpdateTimeoutTimer();
  updateTimeoutTimer = setTimeout(() => {
    updateTimeoutTimer = null;
    if (runId !== updateRunId) return;
    failUpdate(t('system.updateProgress.errors.timeout'), runId);
  }, UPDATE_TIMEOUT_MS);
};

const runSelfUpdate = async (runId: number): Promise<void> => {
  startUpdateTimeout(runId);
  let result: IUpdateApplyResult | null = null;
  try {
    result = await api.post<IUpdateApplyResult>('/system/update/apply');
  } catch (error) {
    if (runId !== updateRunId) return;
    failUpdate(updateErrorMessage(error, t('system.updateProgress.errors.apply')), runId);
    return;
  }
  if (runId !== updateRunId) return;
  if (result?.version) updateTargetVersion.value = result.version;
  if (!updateTargetVersion.value) {
    failUpdate(t('system.updateProgress.errors.unknownVersion'), runId);
    return;
  }
  scheduleUpdatePoll(runId);
};

const runDesktopInstall = async (runId: number): Promise<void> => {
  try {
    const result = await api.post<IUpdateApplyResult>('/system/update/apply');
    if (runId !== updateRunId) return;
    if (result?.version) updateTargetVersion.value = result.version;
    completeUpdate(runId, UPDATE_RELOAD_DESKTOP_MS);
  } catch (error) {
    if (runId !== updateRunId) return;
    failUpdate(updateErrorMessage(error, t('system.updateProgress.errors.apply')), runId);
  }
};

const startUpdateApply = async (): Promise<void> => {
  const runId = updateRunId + 1;
  updateRunId = runId;
  clearUpdateTimers();
  clearUpdateReloadTimer();
  updateDialogError.value = '';
  updateHadConnectionLoss = false;
  updateReconnectAt = 0;
  updateStartedAt = Date.now();
  updateMessage.value = '';
  isUpdating.value = true;

  const desktopInstall = !updateStatus.value?.selfUpdate && Boolean(updateStatus.value?.canInstall);
  updateStage.value = desktopInstall ? 'installing' : 'preparing';

  if (desktopInstall) {
    await runDesktopInstall(runId);
    return;
  }
  await runSelfUpdate(runId);
};

const onUpdateConfirm = (): void => {
  if (updateStage.value !== 'confirm' && updateStage.value !== 'error') return;
  void startUpdateApply();
};

const closeUpdateDialog = (): void => {
  updateRunId += 1;
  clearUpdateTimers();
  clearUpdateReloadTimer();
  isUpdateDialogOpen.value = false;
  updateStage.value = 'confirm';
  updateDialogError.value = '';
  isUpdating.value = false;
  void loadUpdateStatus();
  void checkUpdate();
};

const onUpdateCancel = (): void => closeUpdateDialog();
const onUpdateClose = (): void => closeUpdateDialog();
const onUpdateReload = (): void => {
  updateRunId += 1;
  clearUpdateTimers();
  clearUpdateReloadTimer();
  window.location.reload();
};

const rollbackUpdate = async () => {
  if (!window.confirm(t('system.updateRollbackConfirm'))) return;
  isUpdating.value = true;
  updateMessage.value = '';
  try {
    const result = await api.post<{ from: string | null; to: string }>('/system/update/rollback');
    updateMessage.value = t('system.updateRolledBack', { to: result.to });
  } catch (error) {
    updateMessage.value = error instanceof Error ? error.message : t('system.loadError');
  } finally {
    isUpdating.value = false;
  }
};

onMounted(() => {
  void loadUpdateStatus();
});

onBeforeUnmount(() => {
  updateRunId += 1;
  clearUpdateTimers();
  clearUpdateReloadTimer();
});
</script>
