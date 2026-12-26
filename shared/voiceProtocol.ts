import type { TVoiceTtsOutput } from './voiceSettings.ts';

/**
 * Voice WebSocket protocol v2 (`/ws/voice`).
 *
 * Connection sequence:
 *   1. Client connects and sends a text `hello` frame within 5 seconds.
 *   2. Hub validates `hello`, registers/updates the voice endpoint, resolves the
 *      endpoint profile and starts exactly one orchestrator session.
 *   3. Hub sends `ready` with protocol/session/profile information.
 *   4. Client sends `activate`, `cancel`, `text` and/or binary PCM16LE 16 kHz.
 *   5. Hub sends `request`, `answer`, `tts_start`/binary/`tts_end` (mode `hub`),
 *      `answer` + `tts_end` (modes `client`/`none`), `listening` and `error`.
 *
 * Any binary/text frame other than `hello` before handshake completes is
 * rejected with `{ type: 'error', code: 'invalid_hello', ... }` and close 1008.
 */
export const VOICE_PROTOCOL_VERSION = 2 as const;

export type TVoiceEndpointKind = 'esp32' | 'android' | 'usb' | 'web' | 'custom';
export type TVoiceAudioFormat = 'pcm16';

export interface IVoiceAudioInputCapabilities {
  format: TVoiceAudioFormat;
  sampleRate: number;
}

export interface IVoiceAudioOutputCapabilities {
  format: TVoiceAudioFormat;
  sampleRates: number[];
}

export interface IVoiceTtsCapabilities {
  local: boolean;
  engines?: string[];
}

export interface IVoiceCapabilities {
  audio: {
    input: IVoiceAudioInputCapabilities;
    output: IVoiceAudioOutputCapabilities;
  };
  tts: IVoiceTtsCapabilities;
  wakeWord?: { local: boolean; phrases?: string[] };
  display?: { text?: boolean };
  transport?: 'ws' | 'usb' | 'web';
}

export interface IVoiceHelloMessage {
  type: 'hello';
  protocol: 2;
  deviceId: string;
  deviceKind: TVoiceEndpointKind;
  model: string;
  name?: string;
  firmware?: string;
  capabilities: IVoiceCapabilities;
}

export interface IVoiceProfileSummary {
  id: string;
  name: string;
  ttsOutput: TVoiceTtsOutput;
}

export interface IVoiceReadyProfile extends IVoiceProfileSummary {
  tts: {
    provider: string;
    model?: string;
    voice?: string;
    sampleRate?: number;
  };
}

export interface IVoiceReadyMessage {
  type: 'ready';
  protocol: 2;
  sessionId: string;
  endpointId: string;
  cancel: true;
  profile: IVoiceReadyProfile;
}

export interface IVoiceListeningMessage {
  type: 'listening';
}

export interface IVoiceRequestMessage {
  type: 'request';
  text: string;
  turnId: string;
}

export interface IVoiceAnswerMessage {
  type: 'answer';
  text: string;
  tts: TVoiceTtsOutput;
  turnId: string;
}

export interface IVoiceTtsStartMessage {
  type: 'tts_start';
  sampleRate: number;
  turnId: string;
}

export interface IVoiceTtsEndMessage {
  type: 'tts_end';
  turnId: string;
}

export interface IVoiceErrorMessage {
  type: 'error';
  code: string;
  message: string;
  turnId?: string;
}

export type TVoiceHelloParseResult =
  | { ok: true; hello: IVoiceHelloMessage }
  | { ok: false; error: string };

const ENDPOINT_KINDS: readonly TVoiceEndpointKind[] = ['esp32', 'android', 'usb', 'web', 'custom'];
const TRANSPORTS = ['ws', 'usb', 'web'] as const;
const DEVICE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
const MIN_SAMPLE_RATE = 8000;
const MAX_SAMPLE_RATE = 48000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isSampleRate = (value: unknown): value is number =>
  typeof value === 'number'
  && Number.isFinite(value)
  && Number.isInteger(value)
  && value >= MIN_SAMPLE_RATE
  && value <= MAX_SAMPLE_RATE;

const readOptionalString = (
  value: unknown,
  field: string,
  maxLength = 128,
): { ok: true; value?: string } | { ok: false; error: string } => {
  if (value === undefined) return { ok: true };
  if (typeof value !== 'string') return { ok: false, error: `${field} must be a string` };
  const trimmed = value.trim();
  if (!trimmed) return { ok: false, error: `${field} must not be empty` };
  if (trimmed.length > maxLength) return { ok: false, error: `${field} must be at most ${maxLength} characters` };
  return { ok: true, value: trimmed };
};

const parsePhrases = (value: unknown): { ok: true; value?: string[] } | { ok: false; error: string } => {
  if (value === undefined) return { ok: true };
  if (!Array.isArray(value)) return { ok: false, error: 'capabilities.wakeWord.phrases must be an array' };
  const phrases: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return { ok: false, error: 'capabilities.wakeWord.phrases must contain strings' };
    const trimmed = item.trim();
    if (!trimmed) return { ok: false, error: 'capabilities.wakeWord.phrases must not contain empty strings' };
    if (!phrases.includes(trimmed)) phrases.push(trimmed);
  }
  return { ok: true, value: phrases };
};

/** Strictly validates a v2 `hello` message. Unknown fields are ignored. */
export const parseVoiceHello = (raw: unknown): TVoiceHelloParseResult => {
  if (!isRecord(raw)) return { ok: false, error: 'hello must be an object' };
  if (raw.type !== 'hello') return { ok: false, error: 'first message must have type "hello"' };
  if (raw.protocol !== VOICE_PROTOCOL_VERSION) {
    return { ok: false, error: `unsupported voice protocol version (expected ${VOICE_PROTOCOL_VERSION})` };
  }
  if (typeof raw.deviceId !== 'string' || !DEVICE_ID_PATTERN.test(raw.deviceId)) {
    return { ok: false, error: 'deviceId must match [A-Za-z0-9._:-]{1,128}' };
  }
  if (typeof raw.deviceKind !== 'string' || !(ENDPOINT_KINDS as readonly string[]).includes(raw.deviceKind)) {
    return { ok: false, error: `deviceKind must be one of: ${ENDPOINT_KINDS.join(', ')}` };
  }
  if (typeof raw.model !== 'string') return { ok: false, error: 'model must be a string' };
  const model = raw.model.trim();
  if (!model || model.length > 128) return { ok: false, error: 'model must contain 1 to 128 characters' };

  const nameResult = readOptionalString(raw.name, 'name');
  if (!nameResult.ok) return nameResult;
  const firmwareResult = readOptionalString(raw.firmware, 'firmware');
  if (!firmwareResult.ok) return firmwareResult;

  if (!isRecord(raw.capabilities)) return { ok: false, error: 'capabilities must be an object' };
  const caps = raw.capabilities;
  if (!isRecord(caps.audio)) return { ok: false, error: 'capabilities.audio must be an object' };
  if (!isRecord(caps.audio.input)) return { ok: false, error: 'capabilities.audio.input must be an object' };
  if (!isRecord(caps.audio.output)) return { ok: false, error: 'capabilities.audio.output must be an object' };

  const input = caps.audio.input;
  if (input.format !== 'pcm16') return { ok: false, error: 'capabilities.audio.input.format must be "pcm16"' };
  if (!isSampleRate(input.sampleRate)) {
    return { ok: false, error: `capabilities.audio.input.sampleRate must be an integer ${MIN_SAMPLE_RATE}..${MAX_SAMPLE_RATE}` };
  }
  const output = caps.audio.output;
  if (output.format !== 'pcm16') return { ok: false, error: 'capabilities.audio.output.format must be "pcm16"' };
  if (!Array.isArray(output.sampleRates) || output.sampleRates.length === 0) {
    return { ok: false, error: 'capabilities.audio.output.sampleRates must be a non-empty array' };
  }
  const sampleRates: number[] = [];
  for (const rate of output.sampleRates) {
    if (!isSampleRate(rate)) {
      return { ok: false, error: `capabilities.audio.output.sampleRates must contain integers ${MIN_SAMPLE_RATE}..${MAX_SAMPLE_RATE}` };
    }
    if (!sampleRates.includes(rate)) sampleRates.push(rate);
  }
  sampleRates.sort((left, right) => left - right);

  if (!isRecord(caps.tts)) return { ok: false, error: 'capabilities.tts must be an object' };
  if (typeof caps.tts.local !== 'boolean') return { ok: false, error: 'capabilities.tts.local must be a boolean' };
  let engines: string[] | undefined;
  if (caps.tts.engines !== undefined) {
    if (!Array.isArray(caps.tts.engines)) return { ok: false, error: 'capabilities.tts.engines must be an array' };
    engines = [];
    for (const engine of caps.tts.engines) {
      if (typeof engine !== 'string') return { ok: false, error: 'capabilities.tts.engines must contain strings' };
      const trimmed = engine.trim();
      if (!trimmed) return { ok: false, error: 'capabilities.tts.engines must not contain empty strings' };
      if (!engines.includes(trimmed)) engines.push(trimmed);
    }
  }

  let wakeWord: IVoiceCapabilities['wakeWord'];
  if (caps.wakeWord !== undefined) {
    if (!isRecord(caps.wakeWord)) return { ok: false, error: 'capabilities.wakeWord must be an object' };
    if (typeof caps.wakeWord.local !== 'boolean') {
      return { ok: false, error: 'capabilities.wakeWord.local must be a boolean' };
    }
    const phrasesResult = parsePhrases(caps.wakeWord.phrases);
    if (!phrasesResult.ok) return phrasesResult;
    wakeWord = {
      local: caps.wakeWord.local,
      ...(phrasesResult.value !== undefined ? { phrases: phrasesResult.value } : {}),
    };
  }

  let display: IVoiceCapabilities['display'];
  if (caps.display !== undefined) {
    if (!isRecord(caps.display)) return { ok: false, error: 'capabilities.display must be an object' };
    if (caps.display.text !== undefined && typeof caps.display.text !== 'boolean') {
      return { ok: false, error: 'capabilities.display.text must be a boolean' };
    }
    display = caps.display.text !== undefined ? { text: caps.display.text } : {};
  }

  let transport: IVoiceCapabilities['transport'];
  if (caps.transport !== undefined) {
    if (typeof caps.transport !== 'string' || !(TRANSPORTS as readonly string[]).includes(caps.transport)) {
      return { ok: false, error: `capabilities.transport must be one of: ${TRANSPORTS.join(', ')}` };
    }
    transport = caps.transport as NonNullable<IVoiceCapabilities['transport']>;
  }

  const hello: IVoiceHelloMessage = {
    type: 'hello',
    protocol: 2,
    deviceId: raw.deviceId,
    deviceKind: raw.deviceKind as TVoiceEndpointKind,
    model,
    ...(nameResult.value !== undefined ? { name: nameResult.value } : {}),
    ...(firmwareResult.value !== undefined ? { firmware: firmwareResult.value } : {}),
    capabilities: {
      audio: {
        input: { format: 'pcm16', sampleRate: input.sampleRate },
        output: { format: 'pcm16', sampleRates },
      },
      tts: {
        local: caps.tts.local,
        ...(engines !== undefined ? { engines } : {}),
      },
      ...(wakeWord !== undefined ? { wakeWord } : {}),
      ...(display !== undefined ? { display } : {}),
      ...(transport !== undefined ? { transport } : {}),
    },
  };
  return { ok: true, hello };
};
