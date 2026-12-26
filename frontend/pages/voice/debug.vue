<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1>{{ t('voice.pages.debug.title') }}</h1>
        <p class="mt-2 max-w-3xl text-sm text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.pages.debug.subtitle') }}
        </p>
      </div>
      <VButton color="blue" variant="outline" size="sm" to="/voice/">
        <VIcon name="speaker" class="mr-1 size-4" />
        {{ t('voice.pages.debug.assistant') }}
      </VButton>
    </div>

    <VCard variant="glass" padding="lg" class="mb-4">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex flex-wrap items-center gap-4">
          <VSwitch
            v-model="autoRefresh"
            :label="t('voice.pages.debug.autoRefresh')"
          />
          <span class="text-xs text-gray-dark-30 dark:text-gray-light-10">
            {{ t('voice.pages.debug.total', { count: events.length }) }}
          </span>
          <span v-if="lastUpdated" class="font-mono text-xs text-gray-dark-30 dark:text-gray-light-10">
            {{ formatVoiceTraceTime(lastUpdated) }}
          </span>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <VButton
            type="icon"
            variant="outline"
            color="gray"
            :loading="isLoading"
            :disabled="isLoading"
            :title="t('voice.pages.debug.refresh')"
            :aria-label="t('voice.pages.debug.refresh')"
            @click="refresh"
          >
            <VIcon v-if="!isLoading" name="refresh" class="size-4" />
          </VButton>
          <VButton
            variant="outline"
            color="red"
            size="sm"
            :disabled="isClearing || !events.length"
            @click="openClearDialog"
          >
            <VIcon name="trash" class="mr-1 size-4" />
            {{ t('voice.pages.debug.clear') }}
          </VButton>
        </div>
      </div>
    </VCard>

    <VAlert v-if="error" variant="error" :title="error" class="mb-4" />

    <p v-if="isLoading && !events.length" class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
      {{ t('voice.pages.debug.loading') }}
    </p>

    <VCard v-else-if="!events.length" variant="glass" padding="lg">
      <p class="py-8 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
        {{ t('voice.pages.debug.empty') }}
      </p>
    </VCard>

    <div v-else class="flex flex-col gap-4">
      <VCard
        v-for="session in sessions"
        :key="session.sessionId"
        variant="glass"
        padding="lg"
      >
        <div class="mb-4 flex flex-wrap items-start justify-between gap-2">
          <div class="min-w-0 flex flex-col gap-1">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="text-sm font-semibold text-gray-dark-40 dark:text-white">
                {{ session.endpointName || session.endpointId }}
              </h2>
              <span class="rounded-full bg-gray-light-30/60 px-2 py-1 font-mono text-xs text-gray-dark-30 dark:bg-white/10 dark:text-gray-light-10">
                {{ session.endpointId }}
              </span>
            </div>
            <p class="break-words text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{ t('voice.pages.debug.sessionMeta', {
                model: session.model || '—',
                profile: session.profileName || session.profileId || '—',
              }) }}
            </p>
            <p class="break-all font-mono text-xs text-gray-dark-30 dark:text-gray-light-10">
              {{ session.sessionId }}
            </p>
          </div>
          <span class="text-xs text-gray-dark-30 dark:text-gray-light-10">
            {{ t('voice.pages.debug.total', { count: sessionEventCount(session) }) }}
          </span>
        </div>

        <div class="flex flex-col gap-4">
          <div
            v-for="turn in session.turns"
            :key="turn.key"
            class="flex flex-col gap-2"
          >
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-dark-25 dark:text-gray-main">
              {{ turn.turnId ? t('voice.pages.debug.turn', { id: turn.turnId }) : t('voice.pages.debug.sessionGroup') }}
            </p>

            <VCard
              v-for="event in turn.events"
              :key="event.id"
              variant="outline"
              padding="none"
            >
              <div class="flex flex-col gap-2 px-4 py-3">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-mono text-xs text-gray-dark-30 dark:text-gray-light-10">
                    {{ formatVoiceTraceTime(event.at) }}
                  </span>
                  <span
                    class="rounded-full px-2 py-1 text-xs font-medium"
                    :class="VOICE_TRACE_STAGE_CLASSES[event.stage]"
                  >
                    {{ t(`voice.pages.debug.stages.${event.stage}`) }}
                  </span>
                  <span class="font-mono text-xs font-semibold text-gray-dark-40 dark:text-white">
                    {{ event.event }}
                  </span>
                  <span
                    v-if="event.durationMs !== undefined"
                    class="rounded-full bg-gray-light-30/60 px-2 py-1 font-mono text-xs text-gray-dark-30 dark:bg-white/10 dark:text-gray-light-10"
                  >
                    {{ formatVoiceTraceDuration(event.durationMs) }}
                  </span>
                  <span
                    v-if="event.bytes !== undefined"
                    class="rounded-full bg-gray-light-30/60 px-2 py-1 font-mono text-xs text-gray-dark-30 dark:bg-white/10 dark:text-gray-light-10"
                  >
                    {{ formatVoiceTraceBytes(event.bytes) }}
                  </span>
                </div>

                <p
                  v-if="event.text"
                  class="whitespace-pre-wrap break-words text-sm text-gray-dark-40 dark:text-gray-light-10"
                >
                  {{ event.text }}
                </p>

                <details v-if="event.data && Object.keys(event.data).length" class="text-xs">
                  <summary class="cursor-pointer font-medium text-gray-dark-30 dark:text-gray-light-10">
                    {{ t('voice.pages.debug.data') }}
                  </summary>
                  <pre class="mt-2 overflow-x-auto whitespace-pre-wrap break-words rounded-lg bg-gray-light-30/60 p-3 font-mono text-xs text-gray-dark-40 dark:bg-white/5 dark:text-gray-light-10">{{ prettyVoiceTraceData(event.data) }}</pre>
                </details>
              </div>
            </VCard>
          </div>
        </div>
      </VCard>
    </div>

    <VDialog
      v-if="isClearDialogOpen"
      :title="t('voice.pages.debug.clearTitle')"
      size="sm"
      @close="closeClearDialog"
    >
      <p class="text-sm leading-relaxed text-gray-dark-30 dark:text-gray-light-10">
        {{ t('voice.pages.debug.clearConfirm') }}
      </p>
      <div class="mt-5 flex flex-wrap justify-end gap-2">
        <VButton variant="outline" color="gray" :disabled="isClearing" @click="closeClearDialog">
          {{ t('voice.pages.debug.cancel') }}
        </VButton>
        <VButton color="red" :loading="isClearing" :disabled="isClearing" @click="confirmClear">
          {{ t('voice.pages.debug.clear') }}
        </VButton>
      </div>
    </VDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { VAlert, VButton, VCard, VDialog, VIcon, VSwitch } from 'vuesp-components/components';

import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { api } from '@/utils/helpers.ts';
import {
  VOICE_TRACE_STAGE_CLASSES,
  formatVoiceTraceBytes,
  formatVoiceTraceDuration,
  formatVoiceTraceTime,
  groupVoiceTraceEvents,
  prettyVoiceTraceData,
} from '@/utils/voiceTrace.ts';
import type { IVoiceTraceSessionGroup } from '@/types/voiceTrace.ts';
import type { IVoiceTraceEvent, IVoiceTraceResponse } from '@root/shared/voiceTrace.ts';

const POLL_INTERVAL_MS = 1_000;
const POLL_LIMIT = 200;
const MAX_EVENTS = 500;

const { t } = useI18n();

const events = ref<IVoiceTraceEvent[]>([]);
const latestId = ref(0);
const lastUpdated = ref(0);
const autoRefresh = ref(true);
const isLoading = ref(false);
const isClearing = ref(false);
const isClearDialogOpen = ref(false);
const error = ref('');

let pollTimer: ReturnType<typeof setInterval> | null = null;
let inFlight = false;
let disposed = false;

const sessions = computed<IVoiceTraceSessionGroup[]>(() => groupVoiceTraceEvents(events.value));

const sessionEventCount = (session: IVoiceTraceSessionGroup): number =>
  session.turns.reduce((total, turn) => total + turn.events.length, 0);

const fetchTrace = async (full: boolean): Promise<void> => {
  if (inFlight) return;
  inFlight = true;
  if (full) isLoading.value = true;
  try {
    const afterId = full ? 0 : latestId.value;
    const query = new URLSearchParams({ limit: String(POLL_LIMIT) });
    if (afterId > 0) query.set('afterId', String(afterId));
    const response = await api.get<IVoiceTraceResponse>(`/voice/trace?${query.toString()}`);
    if (disposed) return;

    const storeReset = afterId > 0 && response.latestId < afterId;
    if (full || storeReset) {
      events.value = response.events.slice(-MAX_EVENTS);
    } else {
      const knownId = events.value.length ? events.value[events.value.length - 1]!.id : 0;
      const fresh = response.events.filter(event => event.id > knownId);
      if (fresh.length) events.value = [...events.value, ...fresh].slice(-MAX_EVENTS);
    }
    latestId.value = Math.max(response.latestId, response.events.length ? response.events[response.events.length - 1]!.id : 0);
    lastUpdated.value = Date.now();
    error.value = '';
  } catch (fetchError) {
    if (disposed) return;
    error.value = fetchError instanceof Error && fetchError.message
      ? fetchError.message
      : t('voice.pages.debug.loadFailed');
  } finally {
    inFlight = false;
    if (full) isLoading.value = false;
  }
};

const refresh = async (): Promise<void> => {
  await fetchTrace(true);
};

const openClearDialog = (): void => {
  isClearDialogOpen.value = true;
};

const closeClearDialog = (): void => {
  if (isClearing.value) return;
  isClearDialogOpen.value = false;
};

const confirmClear = async (): Promise<void> => {
  if (isClearing.value) return;
  isClearing.value = true;
  error.value = '';
  try {
    await api.delete<{ ok: boolean }>('/voice/trace');
    if (disposed) return;
    events.value = [];
    latestId.value = 0;
    lastUpdated.value = 0;
    isClearDialogOpen.value = false;
  } catch (clearError) {
    if (disposed) return;
    error.value = clearError instanceof Error && clearError.message
      ? clearError.message
      : t('voice.pages.debug.clearFailed');
  } finally {
    isClearing.value = false;
  }
};

watch(autoRefresh, value => {
  if (value) void fetchTrace(false);
});

onMounted(() => {
  void fetchTrace(true);
  pollTimer = setInterval(() => {
    if (autoRefresh.value) void fetchTrace(false);
  }, POLL_INTERVAL_MS);
});

onBeforeUnmount(() => {
  disposed = true;
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
});
</script>
