import { ref } from 'vue';

import {
  VOICE_INPUT_SAMPLE_RATE,
  concatFloat32,
  encodePcm16Base64,
  resampleTo16k,
} from '@/utils/voiceAudio.ts';

export type TVoiceClipRecorderErrorKey =
  | 'voice.errors.insecureContext'
  | 'voice.errors.microphoneDenied'
  | 'voice.errors.microphoneNotFound'
  | 'voice.errors.microphone'
  | 'voice.pages.asr.recordEmpty';

export interface IVoiceClipRecorderOptions {
  onRecorded: (pcmBase64: string, durationSec: number) => void | Promise<void>;
  onError?: (key: TVoiceClipRecorderErrorKey) => void;
  maxDurationMs?: number;
}

const PROCESSOR_BUFFER_SIZE = 2_048;
const MAX_RECORDING_SECONDS = 60;
const MAX_RECORDING_MS = MAX_RECORDING_SECONDS * 1_000;

const resolveRecordErrorKey = (error: unknown): TVoiceClipRecorderErrorKey => {
  if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'SecurityError')) {
    return 'voice.errors.microphoneDenied';
  }
  if (error instanceof DOMException && error.name === 'NotFoundError') {
    return 'voice.errors.microphoneNotFound';
  }
  return 'voice.errors.microphone';
};

export const useVoiceClipRecorder = (options: IVoiceClipRecorderOptions) => {
  const isPressing = ref(false);
  const isStarting = ref(false);
  const isRecording = ref(false);
  const recordSeconds = ref(0);

  const maxDurationMs = options.maxDurationMs ?? MAX_RECORDING_MS;
  let releasePending = false;
  let disposed = false;
  let inputContext: AudioContext | null = null;
  let mediaStream: MediaStream | null = null;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let processorNode: ScriptProcessorNode | null = null;
  let recordTimer: ReturnType<typeof setInterval> | null = null;
  let recordStartedAt = 0;
  let recordedChunks: Float32Array[] = [];

  const emitError = (key: TVoiceClipRecorderErrorKey): void => {
    if (disposed) return;
    options.onError?.(key);
  };

  const cleanupInput = (): void => {
    if (recordTimer) {
      clearInterval(recordTimer);
      recordTimer = null;
    }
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

  const finishRecording = async (): Promise<void> => {
    if (!isRecording.value) return;
    const duration = Math.max(0, (Date.now() - recordStartedAt) / 1000);
    const inputRate = inputContext?.sampleRate ?? VOICE_INPUT_SAMPLE_RATE;
    isRecording.value = false;
    isPressing.value = false;
    releasePending = false;
    cleanupInput();
    recordSeconds.value = duration;

    const chunks = recordedChunks;
    recordedChunks = [];
    const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    if (!total) {
      emitError('voice.pages.asr.recordEmpty');
      return;
    }
    const merged = concatFloat32(chunks);
    const resampled = resampleTo16k(merged, inputRate);
    if (!resampled.length) {
      emitError('voice.pages.asr.recordEmpty');
      return;
    }
    if (disposed) return;
    await options.onRecorded(encodePcm16Base64(resampled), duration);
  };

  const startRecording = async (): Promise<void> => {
    if (disposed || isRecording.value || isStarting.value) return;
    if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      isPressing.value = false;
      emitError('voice.errors.insecureContext');
      return;
    }
    isStarting.value = true;
    releasePending = false;
    recordSeconds.value = 0;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
          sampleRate: VOICE_INPUT_SAMPLE_RATE,
        },
      });
      mediaStream = stream;
      if (disposed) {
        cleanupInput();
        return;
      }
      let context: AudioContext;
      try {
        context = new AudioContext({ sampleRate: VOICE_INPUT_SAMPLE_RATE });
      } catch {
        context = new AudioContext();
      }
      inputContext = context;
      if (context.state === 'suspended') await context.resume().catch(() => undefined);
      if (disposed) {
        releasePending = false;
        isPressing.value = false;
        cleanupInput();
        return;
      }
      if (releasePending || !isPressing.value) {
        releasePending = false;
        isPressing.value = false;
        cleanupInput();
        emitError('voice.pages.asr.recordEmpty');
        return;
      }

      sourceNode = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(PROCESSOR_BUFFER_SIZE, 1, 1);
      processorNode = processor;
      recordedChunks = [];
      const startedAt = Date.now();
      recordStartedAt = startedAt;
      processor.onaudioprocess = (event: AudioProcessingEvent) => {
        if (!isRecording.value) return;
        const input = event.inputBuffer.getChannelData(0);
        recordedChunks.push(new Float32Array(input));
        if (Date.now() - startedAt >= maxDurationMs) void finishRecording();
      };
      sourceNode.connect(processor);
      processor.connect(context.destination);
      isRecording.value = true;
      recordTimer = setInterval(() => {
        if (!isRecording.value) return;
        recordSeconds.value = (Date.now() - recordStartedAt) / 1000;
      }, 200);
    } catch (error) {
      cleanupInput();
      isPressing.value = false;
      releasePending = false;
      emitError(resolveRecordErrorKey(error));
    } finally {
      isStarting.value = false;
    }
  };

  const onPressStart = (): void => {
    if (disposed || isRecording.value || isStarting.value || isPressing.value) return;
    isPressing.value = true;
    releasePending = false;
    void startRecording();
  };

  const onPressEnd = (): void => {
    if (!isPressing.value && !isRecording.value && !isStarting.value) return;
    isPressing.value = false;
    if (isStarting.value) {
      releasePending = true;
      return;
    }
    if (isRecording.value) void finishRecording();
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.repeat) return;
    onPressStart();
  };

  const dispose = (): void => {
    disposed = true;
    isRecording.value = false;
    isPressing.value = false;
    releasePending = false;
    recordSeconds.value = 0;
    cleanupInput();
    recordedChunks = [];
  };

  return {
    isPressing,
    isStarting,
    isRecording,
    recordSeconds,
    onPressStart,
    onPressEnd,
    onKeyDown,
    dispose,
  };
};
