<template>
  <div>
    <VoiceSectionNav />

    <div class="mb-6">
      <h1>{{ t('voice.title') }}</h1>
      <p class="mt-2 max-w-2xl text-sm text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.subtitle') }}</p>
    </div>

    <VCard class="mb-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-3">
          <span
            class="inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium"
            :class="statusClass"
            role="status"
            aria-live="polite"
          >
            <span class="size-2 rounded-full" :class="statusDotClass" />
            {{ statusLabel }}
          </span>
          <span v-if="isTalking" class="text-xs text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.releaseHint') }}</span>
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
      <p v-if="audioBlocked" class="mt-3 text-xs text-amber-600 dark:text-amber-300">{{ t('voice.soundBlocked') }}</p>
    </VCard>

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
      <div class="flex flex-col gap-4">
        <div class="flex flex-col gap-3 sm:flex-row sm:items-center">
          <button
            type="button"
            class="inline-flex h-12 min-w-44 touch-none select-none items-center justify-center gap-2 rounded-lg px-5 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-main disabled:cursor-not-allowed disabled:opacity-50"
            :class="isTalking ? 'bg-red-600 text-white' : 'bg-cyan-main text-white hover:bg-blue-main'"
            :disabled="!canTalk"
            :aria-pressed="isTalking"
            :aria-label="isTalking ? t('voice.talking') : t('voice.talk')"
            @pointerdown.prevent="startTalking"
            @pointerup="stopTalking"
            @pointercancel="stopTalking"
            @pointerleave="stopTalking"
            @keydown.space.prevent="onTalkKeyDown"
            @keyup.space.prevent="stopTalking"
            @keydown.enter.prevent="onTalkKeyDown"
            @keyup.enter.prevent="stopTalking"
            @contextmenu.prevent
          >
            <VIcon :name="isTalking ? 'stop-circle' : 'speaker'" class="size-5" />
            {{ isTalking ? t('voice.talking') : t('voice.talk') }}
          </button>
          <p class="text-xs leading-relaxed text-gray-dark-30 dark:text-gray-light-10">{{ t('voice.talkHint') }}</p>
        </div>

        <form class="flex flex-col gap-2 sm:flex-row" @submit.prevent="sendText">
          <label :for="textInputId" class="sr-only">{{ t('voice.textPlaceholder') }}</label>
          <input
            :id="textInputId"
            v-model="textInput"
            type="text"
            :placeholder="t('voice.textPlaceholder')"
            :disabled="inputDisabled"
            autocomplete="off"
            class="h-11 min-w-0 flex-1 rounded-md border border-gray-light-10 bg-white/70 px-3 text-sm text-gray-dark-40 outline-none transition focus:border-cyan-main disabled:opacity-60 dark:border-white/10 dark:bg-white/5 dark:text-white"
          />
          <VButton color="blue" :disabled="!canSendText" @click="sendText">
            {{ t('voice.send') }}
          </VButton>
        </form>
      </div>
    </VCard>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { VButton, VCard, VIcon } from 'vuesp-components/components';

import VoiceSectionNav from '@/components/voice/VoiceSectionNav.vue';
import { VOICE_INPUT_SAMPLE_RATE as INPUT_SAMPLE_RATE, resampleTo16k } from '@/utils/voiceAudio.ts';
import type { IVoiceMessage, TVoiceMessageRole, TVoiceStatus } from './types.ts';

const TTS_SAMPLE_RATE = 24_000;
const FRAME_SAMPLES = 1_600; // 100 ms at 16 kHz
const WEB_DEVICE_ID_KEY = 'vuesp-voice-web-device-id';
const WEB_DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const PROCESSOR_BUFFER_SIZE = 2_048;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 10_000;
const MAX_MESSAGES = 100;

const { t, te } = useI18n();
const textInputId = useId();
const feed = useTemplateRef<HTMLElement>('feed');

const status = ref<TVoiceStatus>('connecting');
const socketOpen = ref(false);
const modelReady = ref(false);
const isTalking = ref(false);
const audioBlocked = ref(false);
const messages = ref<IVoiceMessage[]>([]);
const textInput = ref('');

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let reconnectAttempt = 0;
let disposed = false;
let manualClose = false;
let nextMessageId = 1;

let outputContext: AudioContext | null = null;
let nextPlayTime = 0;
let ttsSampleRate = TTS_SAMPLE_RATE;
let ttsEnded = true;
let activeSources = 0;
const activeAudioNodes = new Set<AudioBufferSourceNode>();

let talkActive = false;
let inputContext: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let sourceNode: MediaStreamAudioSourceNode | null = null;
let processorNode: ScriptProcessorNode | null = null;
let pendingInputSamples: number[] = [];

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

const canTalk = computed(() => socketOpen.value && modelReady.value && status.value !== 'error');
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
        input: { format: 'pcm16', sampleRate: INPUT_SAMPLE_RATE },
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

const sendPcmFrame = (samples: ArrayLike<number>): void => {
  if (!samples.length) return;
  const ws = socket;
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(index * 2, Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), true);
  }
  ws.send(buffer);
};

const cleanupInput = (flush: boolean): void => {
  const processor = processorNode;
  processorNode = null;
  if (processor) {
    processor.onaudioprocess = null;
    try {
      processor.disconnect();
    } catch {
      // Already disconnected.
    }
  }
  if (sourceNode) {
    try {
      sourceNode.disconnect();
    } catch {
      // Already disconnected.
    }
    sourceNode = null;
  }
  if (flush && pendingInputSamples.length) sendPcmFrame(pendingInputSamples);
  pendingInputSamples = [];
  if (mediaStream) {
    for (const track of mediaStream.getTracks()) track.stop();
    mediaStream = null;
  }
  const context = inputContext;
  inputContext = null;
  if (context) {
    void context.close().catch(() => undefined);
  }
};

const startMicrophone = async (): Promise<void> => {
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    talkActive = false;
    isTalking.value = false;
    addOnce('error', t('voice.errors.insecureContext'));
    status.value = 'error';
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        channelCount: 1,
        sampleRate: INPUT_SAMPLE_RATE,
      },
    });
    if (!talkActive) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    mediaStream = stream;

    let context: AudioContext;
    try {
      context = new AudioContext({ sampleRate: INPUT_SAMPLE_RATE });
    } catch {
      context = new AudioContext();
    }
    inputContext = context;
    if (context.state === 'suspended') await context.resume().catch(() => undefined);
    if (!talkActive) {
      cleanupInput(false);
      return;
    }

    sourceNode = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(PROCESSOR_BUFFER_SIZE, 1, 1);
    processorNode = processor;
    processor.onaudioprocess = (event: AudioProcessingEvent) => {
      if (!talkActive) return;
      const input = event.inputBuffer.getChannelData(0);
      const resampled = resampleTo16k(input, context.sampleRate);
      for (let index = 0; index < resampled.length; index += 1) pendingInputSamples.push(resampled[index] ?? 0);
      while (pendingInputSamples.length >= FRAME_SAMPLES) {
        sendPcmFrame(pendingInputSamples.splice(0, FRAME_SAMPLES));
      }
    };
    sourceNode.connect(processor);
    processor.connect(context.destination);
  } catch (error) {
    cleanupInput(false);
    talkActive = false;
    isTalking.value = false;
    if (
      error instanceof DOMException
      && (error.name === 'NotAllowedError' || error.name === 'SecurityError')
    ) {
      addOnce('error', t('voice.errors.microphoneDenied'));
    } else if (error instanceof DOMException && error.name === 'NotFoundError') {
      addOnce('error', t('voice.errors.microphoneNotFound'));
    } else {
      addOnce('error', t('voice.errors.microphone'));
    }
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

const startTalking = (): void => {
  if (!canTalk.value || talkActive) return;
  const ws = socket;
  if (status.value === 'thinking' || status.value === 'speaking') {
    sendCancel();
    cleanupAudio();
  }
  talkActive = true;
  isTalking.value = true;
  void ensureOutputContext();
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'activate' }));
  status.value = 'listening';
  void startMicrophone();
};

const stopTalking = (): void => {
  if (!talkActive && !isTalking.value) return;
  talkActive = false;
  isTalking.value = false;
  cleanupInput(true);
  if (status.value === 'listening') status.value = modelReady.value ? 'thinking' : 'loading';
};

const onTalkKeyDown = (event: KeyboardEvent): void => {
  if (event.repeat) return;
  startTalking();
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
    stopTalking();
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
  talkActive = false;
  isTalking.value = false;
  cleanupInput(false);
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
