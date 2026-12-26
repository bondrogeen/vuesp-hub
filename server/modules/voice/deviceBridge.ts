import { EventEmitter } from 'node:events';

import type { DeviceRuntime } from '@core/application/deviceRuntime.ts';
import { parseVoiceHello, type IVoiceHelloMessage } from '@root/shared/voiceProtocol.ts';
import { createVoiceSessionHost, type IVoiceWebSocketVoiceOptions, type TVoiceLogger } from './sessionHost.ts';
import type { IVoiceClient } from './orchestrator.ts';

const OPEN = 1;
const CLOSED = 3;
const VOICE_OPEN_TEXT = '{"type":"voice_open"}';
const VOICE_AUDIO_PREFIX = Buffer.from([0xFF, 0x01]);
// ESPAsyncWebServer delivers large WS frames in TCP chunks; keep each binary
// frame inside a single TCP segment so the device receives it whole.
const MAX_PCM_CHUNK_BYTES = 1024;

export interface IVoiceDeviceBridge {
  reload: () => void;
  close: () => void;
}

export interface IVoiceDeviceBridgeOptions {
  runtime: DeviceRuntime<unknown>;
  voice: IVoiceWebSocketVoiceOptions;
  logger?: TVoiceLogger;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const resolveTarget = (payload: Record<string, unknown>): string | null => {
  for (const key of ['uuid', 'ip', 'name'] as const) {
    const value = payload[key];
    if (typeof value === 'string' && value.length > 0) return value;
  }
  return null;
};

/**
 * Adapter between `/esp` device WebSocket events (deviceRuntime `data`
 * events) and the voice protocol v2 session host. Control messages travel as
 * text frames (via `{"type":"voice_open"}` attach request), audio travels as
 * binary frames tagged `[0xFF, 0x01, ...PCM16LE]` on the device side.
 */
export const createVoiceDeviceBridge = ({
  runtime,
  voice,
  logger,
}: IVoiceDeviceBridgeOptions): IVoiceDeviceBridge => {
  const log = logger ?? voice.logger;
  const sessionHost = createVoiceSessionHost(logger ? { ...voice, logger } : voice);

  class BridgeClient extends EventEmitter implements IVoiceClient {
    readyState = OPEN;
    #closed = false;
    readonly #target: string;
    readonly #onClosed: () => void;

    constructor(target: string, onClosed: () => void) {
      super();
      this.#target = target;
      this.#onClosed = onClosed;
    }

    send(data: string | Buffer | Uint8Array, _options?: { binary?: boolean }): void {
      if (this.readyState !== OPEN) return;
      if (typeof data === 'string') {
        runtime.sendText(this.#target, data);
        return;
      }
      const pcm = Buffer.isBuffer(data) ? data : Buffer.from(data);
      for (let offset = 0; offset < pcm.length; offset += MAX_PCM_CHUNK_BYTES) {
        const chunk = pcm.subarray(offset, offset + MAX_PCM_CHUNK_BYTES);
        if (!chunk.length) continue;
        runtime.sendBinary(this.#target, Buffer.concat([VOICE_AUDIO_PREFIX, chunk]));
      }
    }

    close(_code?: number): void {
      this.#finish();
    }

    terminate(): void {
      this.#finish();
    }

    #finish(): void {
      if (this.#closed) return;
      this.#closed = true;
      this.readyState = CLOSED;
      this.emit('close');
      this.#onClosed();
    }
  }

  const sessions = new Map<string, BridgeClient>();

  const closeSession = (target: string): void => {
    const client = sessions.get(target);
    if (!client) return;
    sessions.delete(target);
    client.close();
  };

  const startSession = (target: string, hello: IVoiceHelloMessage): void => {
    closeSession(target);
    const client = new BridgeClient(target, () => {
      if (sessions.get(target) === client) sessions.delete(target);
    });
    sessions.set(target, client);
    try {
      sessionHost.accept(client, hello);
    } catch (error) {
      log?.('error', `voice device bridge session start failed: ${error instanceof Error ? error.message : String(error)}`);
      closeSession(target);
    }
  };

  const onData = (payload: unknown): void => {
    if (!isRecord(payload) || typeof payload.event !== 'string') return;
    const event = payload.event;
    if (
      event !== 'open'
      && event !== 'close'
      && event !== 'error'
      && event !== 'voice-text'
      && event !== 'voice-audio'
    ) {
      return;
    }
    const target = resolveTarget(payload);
    if (!target) return;

    if (event === 'open') {
      closeSession(target);
      runtime.sendText(target, VOICE_OPEN_TEXT);
      return;
    }

    if (event === 'close' || event === 'error') {
      closeSession(target);
      return;
    }

    if (event === 'voice-audio') {
      const client = sessions.get(target);
      if (!client) return;
      const raw = payload.audio;
      let audio: Buffer | null = null;
      if (Buffer.isBuffer(raw)) audio = raw;
      else if (raw instanceof Uint8Array) audio = Buffer.from(raw);
      else if (raw instanceof ArrayBuffer) audio = Buffer.from(new Uint8Array(raw));
      if (!audio) return;
      client.emit('message', audio, true);
      return;
    }

    const text = typeof payload.text === 'string' ? payload.text : null;
    if (text === null) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return;
    if (parsed.type === 'hello') {
      const result = parseVoiceHello(parsed);
      if (!result.ok) {
        log?.('warn', `voice device hello rejected: ${result.error}`);
        return;
      }
      startSession(target, result.hello);
      return;
    }
    const client = sessions.get(target);
    if (!client) return;
    client.emit('message', Buffer.from(text, 'utf8'), false);
  };

  runtime.on('data', onData);

  return {
    reload: () => {
      sessionHost.reload();
    },
    close: () => {
      runtime.off('data', onData);
      for (const target of [...sessions.keys()]) closeSession(target);
      sessionHost.close();
    },
  };
};
