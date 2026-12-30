import { defineStore } from 'pinia';
import { useToast } from 'vuesp-components/composables';

import { translate } from '@/i18n/index.ts';
import { api, ApiError } from '@/utils/helpers.ts';
import { operationPercent } from '@/utils/voiceModels.ts';
import type { IVoiceModelOperation } from '@root/shared/voiceModels.ts';

export interface IModelProgressItem {
  percent?: number;
  phase?: string;
}

interface ITrackedOperation {
  toastId: number;
  label: string;
  timer?: ReturnType<typeof setTimeout>;
}

const POLL_INTERVAL_MS = 700;
const DONE_TOAST_DURATION_MS = 4000;
const ERROR_TOAST_DURATION_MS = 8000;

const trackedOperations = new Map<string, ITrackedOperation>();

export const useModelProgressStore = defineStore('modelProgress', {
  state: () => ({
    items: {} as Record<number, IModelProgressItem>,
    finishedSeq: 0,
  }),
  actions: {
    setItem(toastId: number, item: IModelProgressItem): void {
      this.items = { ...this.items, [toastId]: item };
    },
    removeItem(toastId: number): void {
      const next = { ...this.items };
      delete next[toastId];
      this.items = next;
    },
    trackOperation(operation: IVoiceModelOperation, label: string): void {
      if (trackedOperations.has(operation.id)) return;

      const toast = useToast();
      const toastId = toast.push({
        title: translate('voice.pages.models.installToast.title'),
        description: label,
        variant: 'info',
        closable: false,
        duration: 0,
      });
      const entry: ITrackedOperation = { toastId, label };
      trackedOperations.set(operation.id, entry);

      const applyProgress = (current: IVoiceModelOperation): void => {
        const percent = operationPercent(current);
        const phase = current.phase || current.message || undefined;
        this.setItem(toastId, {
          ...(percent !== undefined ? { percent } : {}),
          ...(phase ? { phase } : {}),
        });
      };

      const finish = (current: IVoiceModelOperation): void => {
        if (trackedOperations.get(operation.id) !== entry) return;
        trackedOperations.delete(operation.id);
        if (entry.timer !== undefined) clearTimeout(entry.timer);
        toast.remove(toastId);
        this.removeItem(toastId);
        if (current.status === 'done') {
          toast.success({
            title: translate('voice.pages.models.installToast.doneTitle'),
            description: label,
            duration: DONE_TOAST_DURATION_MS,
          });
        } else {
          toast.error({
            title: translate('voice.pages.models.installToast.failedTitle'),
            description: current.error || label,
            duration: ERROR_TOAST_DURATION_MS,
          });
        }
        this.finishedSeq += 1;
      };

      applyProgress(operation);
      if (operation.status === 'done' || operation.status === 'error') {
        finish(operation);
        return;
      }

      const poll = async (): Promise<void> => {
        try {
          const latest = await api.get<IVoiceModelOperation>(
            `/voice/models/operations/${encodeURIComponent(operation.id)}`,
          );
          if (trackedOperations.get(operation.id) !== entry) return;
          applyProgress(latest);
          if (latest.status === 'running') {
            entry.timer = setTimeout(() => {
              void poll();
            }, POLL_INTERVAL_MS);
            return;
          }
          finish(latest);
        } catch (error) {
          if (trackedOperations.get(operation.id) !== entry) return;
          if (error instanceof ApiError && error.status === 404) {
            finish({ ...operation, status: 'error', error: error.message });
            return;
          }
          finish({
            ...operation,
            status: 'error',
            error: error instanceof Error && error.message
              ? error.message
              : translate('voice.pages.models.errors.requestFailed'),
          });
        }
      };

      void poll();
    },
  },
});
