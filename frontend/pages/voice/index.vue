<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-3">
        <h1>{{ t('voice.title') }}</h1>
        <span
          class="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium"
          :class="statusClass"
          role="status"
          aria-live="polite"
        >
          <span class="size-2 rounded-full" :class="statusDotClass" />
          {{ statusLabel }}
        </span>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <VButton
          v-if="showCancel"
          type="icon"
          color="gray"
          :title="t('voice.cancel')"
          :aria-label="t('voice.cancel')"
          @click="cancelTurn"
        >
          <VIcon name="close" class="size-4" />
        </VButton>
        <VButton v-if="audioBlocked" color="blue" size="sm" @click="enableSound">
          <VIcon name="speaker" class="mr-1 size-4" />
          {{ t('voice.enableSound') }}
        </VButton>
        <VButton v-if="!socketOpen" color="gray" size="sm" :loading="status === 'connecting'" @click="reconnect">
          <VIcon name="refresh" class="mr-1 size-4" />
          {{ t('voice.reconnect') }}
        </VButton>
      </div>
    </div>
    <p v-if="audioBlocked" class="mb-4 text-xs text-amber-600 dark:text-amber-300">{{ t('voice.soundBlocked') }}</p>

    <VCard class="mb-4">
      <div ref="feed" class="h-[22rem] space-y-3 overflow-y-auto pr-1" aria-live="polite">
        <p v-if="!messages.length" class="py-16 text-center text-sm text-gray-dark-30 dark:text-gray-light-10">
          {{ t('voice.empty') }}
        </p>
        <div
          v-for="message in messages"
          :key="message.id"
          class="flex"
          :class="message.role === 'request' ? 'justify-end' : 'justify-start'"
        >
          <div class="max-w-[85%] rounded-xl px-3.5 py-2.5 text-sm" :class="messageClass(message.role)">
            <p class="mb-1 text-[10px] font-semibold uppercase tracking-wide opacity-70">{{ roleLabel(message.role) }}</p>
            <p class="whitespace-pre-wrap break-words">{{ message.text }}</p>
          </div>
        </div>
      </div>
    </VCard>

    <VCard>
      <div class="flex flex-col gap-2">
        <div class="flex items-center gap-2">
          <div ref="inputWrap" class="min-w-0 flex-1">
            <VTextField
              v-model="textInput"
              :label="t('voice.inputLabel')"
              :placeholder="t('voice.textPlaceholder')"
              hide-message
              :disabled="inputDisabled || isRecognizing"
              @enter="sendText"
            />
          </div>
          <VButton
            type="icon"
            class="shrink-0"
            :color="isRecording ? 'red' : 'blue'"
            :class="isRecording ? 'border-red-main/70 bg-red-main/10 text-red-main dark:border-red-main/40' : 'border-blue-main/40 text-blue-main'"
            :loading="isRecognizing"
            :disabled="micDisabled"
            :title="micLabel"
            :aria-label="micLabel"
            :aria-pressed="isRecording"
            @pointerdown.prevent="onMicPressStart"
            @pointerup="onMicPressEnd"
            @pointercancel="onMicPressEnd"
            @pointerleave="onMicPressEnd"
            @keydown.space.prevent="onMicKeyDown"
            @keyup.space.prevent="onMicPressEnd"
            @keydown.enter.prevent="onMicKeyDown"
            @keyup.enter.prevent="onMicPressEnd"
            @contextmenu.prevent
          >
            <VIcon v-if="!isRecognizing" name="microphone" class="size-4" :icons="VOICE_ICON_EXTRAS" />
          </VButton>
          <VButton color="blue" class="shrink-0" :disabled="!canSendText || isRecognizing" @click="sendText">
            {{ t('voice.send') }}
          </VButton>
        </div>

        <p v-if="isRecording" class="text-xs text-red-600 dark:text-red-300" role="status" aria-live="polite">
          {{ t('voice.micRecording', { seconds: recordSeconds.toFixed(1) }) }}
        </p>
        <p v-else-if="isRecognizing" class="text-xs text-indigo-600 dark:text-indigo-300" role="status" aria-live="polite">
          {{ t('voice.micRecognizing') }}
        </p>
      </div>
    </VCard>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { VButton, VCard, VIcon, VTextField } from 'vuesp-components/components';
import { useToast } from 'vuesp-components/composables';

import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { useVoiceClipRecorder, type TVoiceClipRecorderErrorKey } from '@/composables/useVoiceClipRecorder.ts';
import { useVoiceSettingsPage } from '@/composables/useVoiceSettingsPage.ts';
import { api } from '@/utils/helpers.ts';
import { VOICE_INPUT_SAMPLE_RATE } from '@/utils/voiceAudio.ts';
import { VOICE_ICON_EXTRAS } from '@/utils/voiceIconExtras.ts';
import { findInstalledVoiceModel } from '@/utils/voiceModels.ts';
import { insertVoiceTranscript } from '@/utils/voiceTranscript.ts';
import { isLocalProviderUrl } from '@/utils/voiceSettings.ts';
import type { IVoiceLabAsrRequest, IVoiceLabAsrResponse, IVoiceSettingsResponse } from '@/types/voice.ts';
import type { IVoiceModelsOverviewResponse } from '@/types/voiceModels.ts';
import type { IVoiceAsrSettings } from '@root/shared/voiceSettings.ts';
import type { IVoiceMessage, TVoiceMessageRole, TVoiceStatus } from './types.ts';

const TTS_SAMPLE_RATE = 24_000;
const WEB_DEVICE_ID_KEY = 'vuesp-voice-web-device-id';
const WEB_DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 10_000;
const MAX_MESSAGES = 100;

const { t, te } = useI18n();
const toast = useToast();
const { form } = useVoiceSettingsPage();
const feed = useTemplateRef<HTMLElement>('feed');
const inputWrap = useTemplateRef<HTMLElement>('inputWrap');

const status = ref<TVoiceStatus>('connecting');
const socketOpen = ref(false);
const modelReady = ref(false);
const audioBlocked = ref(false);
const messages = ref<IVoiceMessage[]>([]);
const textInput = ref('');
const isRecognizing = ref(false);

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let disposed = false;
let manualClose = false;
let nextMessageId = 1;
let inputSelectionAtStart: { start: number; end: number } | null = null;

let outputContext: AudioContext | null = null;
let nextPlayTime = 0;
let ttsSampleRate = TTS_SAMPLE_RATE;
let ttsEnded = true;
let activeSources = 0;
const activeAudioNodes = new Set<AudioBufferSourceNode>();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const statusLabel = computed(() => t(`voice.status.${status.value}`));

const statusClass = computed(() => {
  switch (status.value) {
    case 'ready':
      return 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300';
    case 'listening':
      return 'bg-cyan-main/10 text-cyan-main';
    case 'thinking':
      return 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300';
    case 'speaking':
      return 'bg-violet-500/10 text-violet-600 dark:text-violet-300';
    case 'error':
      return 'bg-red-500/10 text-red-600 dark:text-red-300';
    default:
      return 'bg-amber-500/10 text-amber-600 dark:text-amber-300';
  }
});

const statusDotClass = computed(() => {
  switch (status.value) {
    case 'ready':
      return 'bg-emerald-500';
    case 'listening':
      return 'bg-cyan-main';
    case 'thinking':
      return 'bg-indigo-500';
    case 'speaking':
      return 'bg-violet-500';
    case 'error':
      return 'bg-red-500';
    default:
      return 'bg-amber-500';
  }
});

const inputDisabled = computed(() => !socketOpen.value || !modelReady.value || status.value === 'error');
const canSendText = computed(() => !inputDisabled.value && textInput.value.trim().length > 0);
const showCancel = computed(() => status.value === 'thinking' || status.value === 'speaking');

const roleLabel = (role: TVoiceMessageRole): string => {
  if (role === 'request') return t('voice.requestLabel');
  if (role === 'answer') return t('voice.answerLabel');
  return t('voice.systemLabel');
};

const messageClass = (role: TVoiceMessageRole): string => {
  if (role === 'request') return 'bg-cyan-main/10 text-gray-dark-40 dark:bg-cyan-main/15 dark:text-white';
  if (role === 'answer') return 'bg-gray-light-30 text-gray-dark-40 dark:bg-white/5 dark:text-gray-light-10';
  if (role === 'error') return 'bg-red-500/10 text-red-600 dark:text-red-300';
  return 'bg-amber-500/10 text-amber-700 dark:text-amber-300';
};

const addMessage = (role: TVoiceMessageRole, text: string): void => {
  const trimmed = text.trim();
  if (!trimmed) return;
  messages.value.push({ id: nextMessageId, role, text: trimmed, at: Date.now() });
  if (messages.value.length > MAX_MESSAGES) messages.value = messages.value.slice(-MAX_MESSAGES);
  nextMessageId += 1;
};

const addOnce = (role: TVoiceMessageRole, text: string): void => {
  const trimmed = text.trim();
  const last = messages.value[messages.value.length - 1];
  if (last?.role === role && last.text === trimmed) return;
  addMessage(role, trimmed);
};

const addRequest = (text: string): void => {
  const trimmed = text.trim();
  if (!trimmed) return;
  const last = messages.value[messages.value.length - 1];
  if (last?.role === 'request' && last.text === trimmed && Date.now() - last.at < 2_000) return;
  addMessage('request', trimmed);
};

watch(
  () => messages.value.length,
  async () => {
    await nextTick();
    const element = feed.value;
    if (element) element.scrollTop = element.scrollHeight;
  },
);

const getInputElement = (): HTMLInputElement | null => inputWrap.value?.querySelector<HTMLInputElement>('input') ?? null;

const captureInputSelection = (): { start: number; end: number } | null => {
  const input = getInputElement();
  if (!input || document.activeElement !== input) return null;
  if (typeof input.selectionStart !== 'number' || typeof input.selectionEnd !== 'number') return null;
  return { start: input.selectionStart, end: input.selectionEnd };
};

const insertRecognizedText = (rawText: string): void => {
  const text = rawText.trim();
  if (!text) return;
  const input = getInputElement();
  let start: number | null = null;
  let end: number | null = null;
  if (input && document.activeElement === input && typeof input.selectionStart === 'number' && typeof input.selectionEnd === 'number') {
    start = input.selectionStart;
    end = input.selectionEnd;
  } else if (inputSelectionAtStart) {
    start = inputSelectionAtStart.start;
    end = inputSelectionAtStart.end;
  }
  const result = insertVoiceTranscript(textInput.value, text, start, end);
  textInput.value = result.value;
  inputSelectionAtStart = null;
  void nextTick(() => {
    const field = getInputElement();
    if (!field) return;
    field.focus();
    field.setSelectionRange(result.caretPosition, result.caretPosition);
  });
};

const loadFreshAsrSettings = async (): Promise<IVoiceAsrSettings> => {
  try {
    const response = await api.get<IVoiceSettingsResponse>('/voice/settings');
    const asr = response.settings?.asr;
    if (asr) return asr;
  } catch {
    // Fall back to the values currently loaded in the form.
  }
  return form.value.asr;
};

const recognizeClip = async (pcmBase64: string): Promise<void> => {
  if (disposed || isRecognizing.value) return;
  isRecognizing.value = true;
  try {
    const asr = await loadFreshAsrSettings();
    if (disposed) return;
    if (asr.provider === 'sherpa') {
      try {
        const overview = await api.get<IVoiceModelsOverviewResponse>('/voice/models/');
        if (disposed) return;
        const installed = Array.isArray(overview.installed) ? overview.installed : [];
        if (!findInstalledVoiceModel(installed, 'asr', asr.model)) {
          toast.error(t('voice.pages.asr.modelNotInstalled'));
          return;
        }
      } catch {
        // Let the ASR endpoint report the error if the model list is unavailable.
      }
    }
    const apiKey = asr.provider === 'openai' && !isLocalProviderUrl(asr.url) && typeof asr.apiKey === 'string' ? asr.apiKey.trim() : '';
    const payload: IVoiceLabAsrRequest = {
      pcmBase64,
      sampleRate: VOICE_INPUT_SAMPLE_RATE,
      language: asr.language,
      provider: asr.provider,
      ...(asr.provider === 'openai' ? { url: asr.url } : {}),
      model: asr.model,
      customWords: asr.customWords,
      replacements: asr.replacements,
      ...(apiKey ? { apiKey } : {}),
    };
    const response = await api.post<IVoiceLabAsrResponse>('/voice/lab/asr', {
      body: JSON.stringify(payload),
    });
    if (disposed) return;
    const text = typeof response.text === 'string' ? response.text : '';
    if (!text.trim()) {
      toast.error(t('voice.pages.asr.emptyResult'));
      return;
    }
    insertRecognizedText(text);
  } catch (error) {
    if (disposed) return;
    const message = error instanceof Error && error.message.trim() ? error.message.trim() : '';
    toast.error(message || t('voice.pages.asr.errorFallback'));
  } finally {
    inputSelectionAtStart = null;
    if (!disposed) isRecognizing.value = false;
  }
};

const handleClipError = (key: TVoiceClipRecorderErrorKey): void => {
  if (disposed) return;
  toast.error(t(key));
};

const {
  isRecording,
  recordSeconds,
  onPressStart: startClipPress,
  onPressEnd: endClipPress,
  dispose: disposeClipRecorder,
} = useVoiceClipRecorder({
  onRecorded: (pcmBase64) => recognizeClip(pcmBase64),
  onError: handleClipError,
});

const micDisabled = computed(() => inputDisabled.value || isRecognizing.value);
const micLabel = computed(() => {
  if (isRecognizing.value) return t('voice.micRecognizing');
  if (isRecording.value) return t('voice.micReleaseTitle');
  return t('voice.micTitle');
});

const onMicPressStart = (): void => {
  if (disposed || inputDisabled.value || isRecognizing.value) return;
  inputSelectionAtStart = captureInputSelection();
  startClipPress();
};

const onMicPressEnd = (): void => endClipPress();

const onMicKeyDown = (event: KeyboardEvent): void => {
  if (event.repeat) return;
  onMicPressStart();
};

const ensureOutputContext = async (): Promise<AudioContext | null> => {
  try {
    if (!outputContext) outputContext = new AudioContext();
    if (outputContext.state === 'suspended') await outputContext.resume().catch(() => undefined);
    audioBlocked.value = outputContext.state !== 'running';
    return outputContext;
  } catch {
    audioBlocked.value = true;
    return null;
  }
};

const getOutputContext = (): AudioContext | null => {
  try {
    if (!outputContext) outputContext = new AudioContext();
    if (outputContext.state !== 'running') audioBlocked.value = true;
    return outputContext;
  } catch {
    audioBlocked.value = true;
    return null;
  }
};

const enableSound = async (): Promise<void> => {
  await ensureOutputContext();
};

const finishSpeakingIfIdle = (): void => {
  if (activeSources === 0 && ttsEnded) {
    if (socketOpen.value) status.value = modelReady.value ? 'ready' : 'loading';
  }
};

const handleTtsBinary = (buffer: ArrayBuffer): void => {
  const context = getOutputContext();
  if (!context) return;
  const sampleCount = Math.floor(buffer.byteLength / 2);
  if (!sampleCount) return;

  const view = new DataView(buffer);
  const samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    const value = view.getInt16(index * 2, true);
    samples[index] = value < 0 ? value / 0x8000 : value / 0x7fff;
  }

  try {
    const audioBuffer = context.createBuffer(1, sampleCount, ttsSampleRate);
    audioBuffer.copyToChannel(samples, 0);
    const source = context.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(context.destination);
    const startAt = Math.max(context.currentTime + 0.02, nextPlayTime);
    activeSources += 1;
    activeAudioNodes.add(source);
    source.onended = () => {
      activeAudioNodes.delete(source);
      activeSources = Math.max(0, activeSources - 1);
      finishSpeakingIfIdle();
    };
    source.start(startAt);
    nextPlayTime = startAt + audioBuffer.duration;
  } catch {
    addOnce('error', t('voice.errors.audio'));
  }
};

const getWebDeviceId = (): string => {
  try {
    const existing = localStorage.getItem(WEB_DEVICE_ID_KEY);
    if (existing && WEB_DEVICE_ID_PATTERN.test(existing)) return existing;
    const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    const id = `web:${uuid}`;
    localStorage.setItem(WEB_DEVICE_ID_KEY, id);
    return id;
  } catch {
    return `web:${Date.now().toString(36)}`;
  }
};

const sendHello = (ws: WebSocket): void => {
  ws.send(JSON.stringify({
    type: 'hello',
    protocol: 2,
    deviceId: getWebDeviceId(),
    deviceKind: 'web',
    model: 'vuesp-hub-web',
    name: 'Веб-интерфейс',
    capabilities: {
      audio: {
        input: { format: 'pcm16', sampleRate: VOICE_INPUT_SAMPLE_RATE },
        output: {
          format: 'pcm16',
          sampleRates: [8000, 16_000, 22_050, 24_000, 44_100, 48_000],
        },
      },
      tts: { local: false },
      display: { text: true },
      transport: 'web',
    },
  }));
};

const handleServerText = (raw: string): void => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') return;

  if (parsed.type === 'ready') {
    modelReady.value = true;
    status.value = 'ready';
    return;
  }
  if (parsed.type === 'listening') {
    if (socketOpen.value) status.value = 'listening';
    return;
  }
  if (parsed.type === 'request') {
    const text = typeof parsed.text === 'string' ? parsed.text : '';
    if (text) {
      addRequest(text);
      status.value = 'thinking';
    }
    return;
  }
  if (parsed.type === 'answer') {
    const text = typeof parsed.text === 'string' ? parsed.text : '';
    if (text) addMessage('answer', text);
    const answerTts = parsed.tts === 'client' || parsed.tts === 'none' ? parsed.tts : 'hub';
    if (answerTts !== 'hub') {
      ttsEnded = true;
      if (socketOpen.value) status.value = modelReady.value ? 'ready' : 'loading';
      return;
    }
    if (activeSources === 0 && ttsEnded && status.value !== 'speaking') {
      if (socketOpen.value) status.value = modelReady.value ? 'ready' : 'loading';
    }
    return;
  }
  if (parsed.type === 'tts_start') {
    const sampleRate = typeof parsed.sampleRate === 'number' && Number.isFinite(parsed.sampleRate) && parsed.sampleRate > 0
      ? parsed.sampleRate
      : TTS_SAMPLE_RATE;
    ttsSampleRate = sampleRate;
    ttsEnded = false;
    if (socketOpen.value) status.value = 'speaking';
    return;
  }
  if (parsed.type === 'tts_end') {
    ttsEnded = true;
    finishSpeakingIfIdle();
    return;
  }
  if (parsed.type === 'error') {
    const code = typeof parsed.code === 'string' && parsed.code.trim() ? parsed.code.trim() : '';
    const codeKey = code ? `voice.errors.${code}` : '';
    const rawMessage = typeof parsed.message === 'string' ? parsed.message.trim() : '';
    const message = codeKey && te(codeKey)
      ? t(codeKey)
      : rawMessage || t('voice.errors.invalidMessage');
    addOnce('error', message);
    modelReady.value = false;
    status.value = 'error';
  }
};

const sendCancel = (): void => {
  const ws = socket;
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'cancel' }));
};

const cancelTurn = (): void => {
  sendCancel();
  cleanupAudio();
  if (socketOpen.value) status.value = modelReady.value ? 'ready' : 'loading';
};

const sendText = (): void => {
  if (!canSendText.value) return;
  const text = textInput.value.trim();
  if (!text) return;
  const ws = socket;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  void ensureOutputContext();
  ws.send(JSON.stringify({ type: 'text', text }));
  addRequest(text);
  textInput.value = '';
  status.value = 'thinking';
};

const wsUrl = (): string => {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws/voice`;
};

const scheduleReconnect = (): void => {
  if (disposed || manualClose || reconnectTimer) return;
  const delay = Math.min(RECONNECT_BASE_MS * 2 ** reconnectAttempt, RECONNECT_MAX_MS);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
};

const connect = (): void => {
  if (disposed) return;
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) return;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  status.value = 'connecting';
  socketOpen.value = false;
  modelReady.value = false;

  let ws: WebSocket;
  try {
    ws = new WebSocket(wsUrl());
  } catch {
    status.value = 'error';
    addOnce('error', t('voice.errors.connection'));
    scheduleReconnect();
    return;
  }
  socket = ws;
  ws.binaryType = 'arraybuffer';

  ws.onopen = () => {
    if (socket !== ws) return;
    socketOpen.value = true;
    reconnectAttempt = 0;
    status.value = 'loading';
    try {
      sendHello(ws);
    } catch {
      status.value = 'error';
      addOnce('error', t('voice.errors.connection'));
    }
  };
  ws.onmessage = (event: MessageEvent) => {
    if (socket !== ws) return;
    if (typeof event.data === 'string') {
      handleServerText(event.data);
      return;
    }
    if (event.data instanceof ArrayBuffer) {
      handleTtsBinary(event.data);
      return;
    }
    if (event.data instanceof Blob) {
      void event.data.arrayBuffer().then(buffer => {
        if (socket === ws) handleTtsBinary(buffer);
      }).catch(() => undefined);
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    socketOpen.value = false;
    modelReady.value = false;
    if (disposed || manualClose) {
      status.value = 'error';
      return;
    }
    status.value = 'error';
    addOnce('error', t('voice.errors.disconnected'));
    scheduleReconnect();
  };
};

const reconnect = (): void => {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  reconnectAttempt = 0;
  const previous = socket;
  socket = null;
  if (previous) {
    try {
      previous.close();
    } catch {
      // Ignore a socket that is already closed.
    }
  }
  connect();
};

const cleanupAudio = (): void => {
  for (const source of activeAudioNodes) {
    try {
      source.stop();
      source.disconnect();
    } catch {
      // The source has already finished.
    }
  }
  activeAudioNodes.clear();
  activeSources = 0;
  ttsEnded = true;
  nextPlayTime = 0;
  const context = outputContext;
  outputContext = null;
  if (context) void context.close().catch(() => undefined);
};

onMounted(() => {
  connect();
});

onBeforeUnmount(() => {
  disposed = true;
  manualClose = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  inputSelectionAtStart = null;
  isRecognizing.value = false;
  disposeClipRecorder();
  const current = socket;
  socket = null;
  if (current) {
    try {
      current.close();
    } catch {
      // Ignore a socket that is already closed.
    }
  }
  cleanupAudio();
});
</script>
