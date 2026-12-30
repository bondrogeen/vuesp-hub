import WebSocket, { type RawData } from 'ws';

import type { IVoiceSettings, TVoiceTtsOutput } from '@root/shared/voiceSettings.ts';
import {
  VOICE_PROTOCOL_VERSION,
  type IVoiceReadyProfile,
} from '@root/shared/voiceProtocol.ts';
import type { IVoiceTraceDraft, TVoiceTraceCallback } from '@root/shared/voiceTrace.ts';
import { renderVoicePromptContext } from './context.ts';
import type { IHaEntity } from './mapping.ts';
import {
  callVoiceTool,
  filterTargets,
  isBroadcastUtterance,
  isEntityMentionedInText,
  isTextMentionedInText,
  matchesEntityText,
  resolveNameFilter,
  type IMcpDeps,
} from './mcp.ts';
import type { ILlmMessage, ITurnCheckResult, IVoiceProviders } from './providers.ts';

export type TOrchestratorProviders = Pick<IVoiceProviders, 'asr' | 'tts' | 'llm'>;

/**
 * Minimal WebSocket-like client accepted by the orchestrator. Real `ws`
 * WebSocket instances and in-process bridge clients both satisfy it.
 */
export interface IVoiceClient {
  readyState: number;
  send(data: string | Buffer | Uint8Array, options?: { binary?: boolean }): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
  off(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
  close?(code?: number): void;
  terminate?(): void;
}

export interface IVoiceOrchestratorOptions {
  settings: IVoiceSettings;
  deps: IMcpDeps;
  providers: TOrchestratorProviders;
  sessionId: string;
  endpointId: string;
  profile: IVoiceReadyProfile;
  logger?: (level: 'info' | 'warn' | 'error', message: string) => void;
  trace?: TVoiceTraceCallback;
}

export interface IVoiceOrchestratorReload {
  settings: IVoiceSettings;
  providers: TOrchestratorProviders;
  profile: IVoiceReadyProfile;
}

export interface IVoiceOrchestratorSession {
  close(): void;
  reload(config: IVoiceOrchestratorReload): void;
}

const INPUT_SAMPLE_RATE = 16_000;
const TTS_CHUNK_BYTES = 8_192;
const TTS_PACING_LEAD_MS = 700;
const TTS_PREBUFFER_MS = 3_000;
const TTS_MIN_SEND_INTERVAL_MS = 50;
const PRE_ROLL_MS = 300;
const MAX_TOOL_ROUNDS = 4;
const ERROR_RECOVERY_MS = 1_500;
const MAX_FRAGMENT_CHARS = 300;
const MAX_SPOKEN_ANSWER_CHARS = 200;
const FALLBACK_ASR_TEXT = 'Не расслышал, повторите, пожалуйста.';
const FALLBACK_DONE_TEXT = 'Готово.';
const FALLBACK_UNKNOWN_COMMAND_TEXT = 'Не понял команду. Повторите, пожалуйста.';
const FALLBACK_ASR_ERROR = 'Не удалось распознать речь. Попробуйте ещё раз.';
const FALLBACK_TURN_ERROR = 'Не удалось получить ответ. Попробуйте ещё раз.';
const FALLBACK_PLANNED_ERROR = 'Не удалось выполнить команду.';
const VOICE_CONTEXT_INSTRUCTION =
  'Используй точные имена и зоны из списка. На вопросы о показаниях отвечай по актуальным показаниям датчиков в сообщении пользователя.';

const VOICE_TOOLS_INSTRUCTION =
  'Для управления обязательно вызывай инструмент и не отвечай, что действие выполнено, без вызова инструмента. Для нескольких устройств вызывай инструмент ОДИН раз и указывай в name общую часть названия, не перечисляй устройства по одному. Примеры: «выключи все реле» → один turn_off с {"name":"Реле"}; «выключи все устройства» → один turn_off с {}; «выключи свет в зале» → один turn_off с {"name":"Свет","area":"Зал"}; «сделай свет в зале потише» → set_light с {"name":"Свет","area":"Зал","brightness":30}; «поставь свет на 50%» → set_light с {"name":"Свет","brightness":50}. Если устройства или подходящего инструмента нет в списке, не вызывай другой инструмент и не подменяй устройство — ответь, что не умеешь это сделать.';

const TOOL_ERROR_TEXT_LIMIT = 200;

interface IVoiceLlmTool {
  alias: string;
  name: string;
  description: string;
  extra: Record<string, unknown>;
  domains: readonly string[];
}

const VOICE_LLM_TOOLS: readonly IVoiceLlmTool[] = [
  {
    alias: 'turn_on',
    name: 'intent__HassTurnOn',
    description: 'Включить устройство',
    extra: {},
    domains: ['light', 'switch', 'cover', 'valve'],
  },
  {
    alias: 'turn_off',
    name: 'intent__HassTurnOff',
    description: 'Выключить устройство',
    extra: {},
    domains: ['light', 'switch', 'cover', 'valve'],
  },
  {
    alias: 'set_light',
    name: 'light__HassLightSet',
    description: 'Установить яркость света 0..100 (brightness): потише, ярче, притуши, на N%',
    extra: { brightness: { type: 'number' } },
    domains: ['light'],
  },
  {
    alias: 'set_position',
    name: 'intent__HassSetPosition',
    description: 'Установить положение 0..100 (position)',
    extra: { position: { type: 'number' } },
    domains: ['cover', 'valve'],
  },
];

const VOICE_LLM_ALIAS_TO_NAME: Record<string, string> = Object.fromEntries(
  VOICE_LLM_TOOLS.map(tool => [tool.alias, tool.name]),
);

interface IWildcardPlan {
  tool: string;
  args: Record<string, unknown>;
}

const WILDCARD_WAKE_WORDS = new Set(['алиса', 'алекса', 'окей', 'эй']);
const WILDCARD_WORD_TOKENS = new Set(['все', 'всё', 'весь', 'вся', 'всех']);
const WILDCARD_OBJECT_TOKENS = new Set([
  'устройства',
  'устройство',
  'устройств',
  'приборы',
  'прибор',
  'приборов',
  'девайсы',
  'девайс',
  'всё',
  'все',
]);
const WILDCARD_VERB_TOOLS: Record<string, string> = {
  включи: 'intent__HassTurnOn',
  включить: 'intent__HassTurnOn',
  вруби: 'intent__HassTurnOn',
  зажги: 'intent__HassTurnOn',
  выключи: 'intent__HassTurnOff',
  выключить: 'intent__HassTurnOff',
  отключи: 'intent__HassTurnOff',
  выруби: 'intent__HassTurnOff',
  погаси: 'intent__HassTurnOff',
};
const WILDCARD_QUESTION_TOKENS = new Set([
  'ли',
  'как',
  'что',
  'чем',
  'где',
  'куда',
  'какой',
  'какая',
  'какие',
  'какое',
  'сколько',
  'почему',
  'зачем',
  'когда',
  'можно',
  'нельзя',
  'или',
  'не',
]);

const normalizePlannedText = (text: string): string =>
  text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[\p{P}\p{S}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Deterministic fast-path for wildcard control commands such as
 * «выключи все реле» or «включи всё в зале». Returns null for everything else
 * so the normal LLM path handles it.
 */
const planWildcardCommand = (transcript: string): IWildcardPlan | null => {
  if (/\?\s*$/.test(transcript.trim())) return null;
  const normalized = normalizePlannedText(transcript);
  if (!normalized) return null;
  const tokens = normalized.split(' ');
  let verbIndex = -1;
  for (let index = 0; index < tokens.length && index < 4; index += 1) {
    const token = tokens[index]!;
    if (WILDCARD_VERB_TOOLS[token]) {
      verbIndex = index;
      break;
    }
    if (!WILDCARD_WAKE_WORDS.has(token)) return null;
  }
  if (verbIndex < 0) return null;
  const tool = WILDCARD_VERB_TOOLS[tokens[verbIndex]!]!;
  let next = verbIndex + 1;
  const wildcardToken = tokens[next];
  if (!wildcardToken || !WILDCARD_WORD_TOKENS.has(wildcardToken)) return null;
  while (next < tokens.length && WILDCARD_WORD_TOKENS.has(tokens[next]!)) next += 1;
  const restTokens = tokens.slice(next);
  if (restTokens.some(token => WILDCARD_VERB_TOOLS[token] || WILDCARD_QUESTION_TOKENS.has(token))) {
    return null;
  }
  const remainder = restTokens.join(' ');
  let objectPart = remainder;
  let areaPart = '';
  if (remainder) {
    const areaMatch = /^(.*?)\s+в\s+(.+)$/.exec(remainder);
    if (areaMatch) {
      objectPart = areaMatch[1].trim();
      areaPart = areaMatch[2].trim();
    } else if (/^в\s+/.test(remainder)) {
      objectPart = '';
      areaPart = remainder.replace(/^в\s+/, '').trim();
    }
  }
  const objectTokens = objectPart ? objectPart.split(' ') : [];
  const areaTokens = areaPart ? areaPart.split(' ') : [];
  if (objectTokens.length > 4 || areaTokens.length > 3) return null;
  if (areaPart && !areaTokens.length) return null;
  if (objectTokens.some(token => WILDCARD_QUESTION_TOKENS.has(token) || WILDCARD_VERB_TOOLS[token])) {
    return null;
  }
  const genericObject = !objectPart
    || (objectTokens.length === 1 && WILDCARD_OBJECT_TOKENS.has(objectTokens[0]!));
  const args: Record<string, unknown> = {};
  if (!genericObject) args.name = objectPart;
  if (areaPart) args.area = areaPart;
  return { tool, args };
};

const CANCEL_PHRASES = new Set([
  'отмена',
  'отмени',
  'отменить',
  'стоп',
  'хватит',
  'замолчи',
  'прекрати',
  'выключись',
  'достаточно',
  'отбой',
  'заверши диалог',
  'отмена диалога',
  'хватит слушать',
  'остановись',
  'перестань',
  'останови',
  'остановить',
  'закончи',
  'закончить',
  'помолчи',
  'не надо',
  'тише',
  'тихо',
  'до свидания',
  'пока',
  'отключись',
  'отключи',
]);

const normalizeCancelPhrase = (text: string): string =>
  text
    .toLowerCase()
    .trim()
    .replace(/(?<![\p{L}])пожалуйста(?![\p{L}])/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');

const isCancelPhrase = (text: string): boolean => CANCEL_PHRASES.has(normalizeCancelPhrase(text));

interface IDialogTurn {
  user: string;
  assistant: string;
}

const rawDataToBuffer = (data: RawData): Buffer => {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(new Uint8Array(data));
  return Buffer.from(data as ArrayBuffer);
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const computeRms = (pcm: Buffer): number => {
  const samples = Math.floor(pcm.length / 2);
  if (!samples) return 0;
  let sum = 0;
  for (let index = 0; index < samples; index += 1) {
    const sample = pcm.readInt16LE(index * 2);
    sum += sample * sample;
  }
  return Math.sqrt(sum / samples);
};

const splitForSpeech = (text: string): string[] => {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return [];
  const fragments: string[] = [];
  let current = '';
  const flush = (): void => {
    const trimmed = current.trim();
    if (trimmed) fragments.push(trimmed);
    current = '';
  };
  for (const char of normalized) {
    current += char;
    if (/[.?!…]/.test(char) || current.length >= MAX_FRAGMENT_CHARS) flush();
  }
  flush();
  return fragments;
};

const clampSpokenAnswer = (raw: string): string => {
  const original = raw.trim();
  if (!original) return original;
  const normalized = original
    .replace(/^\s*(?:[-*•]|\d+[.)])\s+/gm, '')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/[*_`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return original;
  const sentences: string[] = [];
  let current = '';
  for (const char of normalized) {
    current += char;
    if (/[.?!…]/.test(char)) {
      sentences.push(current.trim());
      current = '';
    }
  }
  if (current.trim()) sentences.push(current.trim());
  let text = sentences.slice(0, 2).join(' ').trim();
  if (!text) return original;
  if (text.length > MAX_SPOKEN_ANSWER_CHARS) {
    let cut = text.slice(0, MAX_SPOKEN_ANSWER_CHARS);
    if (text.charAt(MAX_SPOKEN_ANSWER_CHARS) && !/\s/.test(text.charAt(MAX_SPOKEN_ANSWER_CHARS))) {
      const lastSpace = cut.lastIndexOf(' ');
      if (lastSpace > 0) cut = cut.slice(0, lastSpace);
    }
    text = cut.replace(/[\s,;:—–-]+$/u, '').trim();
    if (!/[.!?…]$/.test(text)) text += '.';
  }
  return text || original;
};

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise<void>(resolve => {
    if (signal.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

const parseToolArguments = (raw: string): Record<string, unknown> => {
  if (!raw.trim()) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

const isWildcardArea = (value: string): boolean => {
  const normalized = value.trim().toLowerCase().replace(/ё/g, 'е');
  return normalized === 'all' || normalized === 'все' || normalized === 'весь' || normalized === 'вся';
};

const normalizeToolArguments = (args: Record<string, unknown>): Record<string, unknown> => {
  const normalized: Record<string, unknown> = { ...args };
  const nameValue = normalized.name;
  const nameMissing = nameValue === undefined
    || nameValue === null
    || (typeof nameValue === 'string' && !nameValue.trim());
  if (nameMissing && typeof normalized.object === 'string' && normalized.object.trim()) {
    normalized.name = normalized.object;
    delete normalized.object;
  }
  return normalized;
};

interface ITextToolCall {
  name: string;
  arguments: Record<string, unknown>;
}

/**
 * Some small LLMs emit a tool call as plain JSON in the assistant content
 * instead of `tool_calls`. Recognizes a single object with a known tool name
 * and object/JSON-string arguments; returns null otherwise.
 */
const parseTextToolCall = (
  content: string,
  availableNames: ReadonlySet<string>,
): ITextToolCall | null => {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.name !== 'string' || !availableNames.has(parsed.name)) {
    return null;
  }
  let args: Record<string, unknown>;
  if (isRecord(parsed.arguments)) {
    args = parsed.arguments;
  } else if (typeof parsed.arguments === 'string') {
    try {
      const parsedArgs: unknown = JSON.parse(parsed.arguments);
      if (!isRecord(parsedArgs)) return null;
      args = parsedArgs;
    } catch {
      return null;
    }
  } else {
    return null;
  }
  return { name: parsed.name, arguments: args };
};

const compactToolResult = (result: string, success: boolean): string => {
  if (success) return JSON.stringify({ success: true });
  let errorText = '';
  try {
    const parsed: unknown = JSON.parse(result);
    if (isRecord(parsed) && typeof parsed.error === 'string') errorText = parsed.error;
  } catch {
    // Fall back to the raw result text below.
  }
  if (!errorText) errorText = result.slice(0, TOOL_ERROR_TEXT_LIMIT);
  return JSON.stringify({ success: false, error: errorText });
};

/**
 * In-process voice session for a single `/ws/voice` WebSocket connection.
 * Implements voice protocol v2: ready handshake, turnId correlation, profile
 * TTS output mode (`hub` streams PCM, `client`/`none` return text only) and
 * cancel/activation generation handling.
 */
export const attachVoiceOrchestrator = (
  client: IVoiceClient,
  { settings, deps, providers, sessionId, endpointId, profile, logger, trace }: IVoiceOrchestratorOptions,
): IVoiceOrchestratorSession => {
  let closed = false;
  let generation = 0;
  let controller: AbortController | null = null;
  let recoveryTimer: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let capturing = false;
  let turnCheck: { token: number; controller: AbortController } | null = null;
  let turnCheckSeq = 0;
  let turnSeq = 0;
  let ttsOutput: TVoiceTtsOutput = settings.tts.output;
  const nextTurnId = (): string => {
    turnSeq += 1;
    return `t_${turnSeq}`;
  };

  let preRollChunks: Buffer[] = [];
  let preRollBytes = 0;
  let utteranceChunks: Buffer[] = [];
  let utteranceBytes = 0;
  let speechStarted = false;
  let silenceMs = 0;
  let utteranceMs = 0;
  let noSpeechMs = 0;
  let activatedAt: number | null = null;
  let captureFrames = 0;
  let captureBytes = 0;
  let turnStartedAt: number | null = null;
  let audioTrace: { turnId: string; bytes: number; chunks: number; sampleRate: number } | null = null;
  const history: IDialogTurn[] = [];

  const isOpen = (): boolean => !closed && client.readyState === WebSocket.OPEN;

  const errorMessage = (error: unknown): string =>
    error instanceof Error ? error.message : String(error);

  const emitTrace = (draft: IVoiceTraceDraft): void => {
    if (!trace) return;
    try {
      trace(draft);
    } catch {
      // Tracing must never break the voice pipeline.
    }
  };

  const flushAudioTrace = (): void => {
    const current = audioTrace;
    audioTrace = null;
    if (!current || current.bytes <= 0) return;
    emitTrace({
      stage: 'output',
      event: 'tts_audio',
      turnId: current.turnId,
      bytes: current.bytes,
      data: { chunks: current.chunks, sampleRate: current.sampleRate },
    });
  };

  const traceOutput = (payload: Record<string, unknown>): void => {
    const type = typeof payload.type === 'string' ? payload.type : 'unknown';
    const turnId = typeof payload.turnId === 'string' ? payload.turnId : undefined;
    const text = type === 'request' || type === 'answer'
      ? typeof payload.text === 'string' ? payload.text : undefined
      : type === 'error'
        ? typeof payload.message === 'string' ? payload.message : undefined
        : undefined;
    const data: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(payload)) {
      if (key === 'type') continue;
      data[key] = value;
    }
    emitTrace({
      stage: 'output',
      event: type,
      ...(turnId !== undefined ? { turnId } : {}),
      ...(text !== undefined ? { text } : {}),
      data,
    });
  };

  const sendJson = (payload: Record<string, unknown>): void => {
    if (!isOpen()) return;
    try {
      client.send(JSON.stringify(payload));
      traceOutput(payload);
    } catch (error) {
      logger?.('warn', `voice orchestrator send failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const sendBinary = (pcm: Buffer): void => {
    if (!isOpen() || !pcm.length) return;
    try {
      client.send(pcm, { binary: true });
      if (audioTrace) {
        audioTrace.bytes += pcm.length;
        audioTrace.chunks += 1;
      }
    } catch (error) {
      logger?.('warn', `voice orchestrator binary send failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const sendReady = (): void => {
    sendJson({
      type: 'ready',
      protocol: VOICE_PROTOCOL_VERSION,
      sessionId,
      endpointId,
      cancel: true,
      profile: {
        id: profile.id,
        name: profile.name,
        ttsOutput: profile.ttsOutput,
        tts: { ...profile.tts },
      } satisfies IVoiceReadyProfile,
    });
  };

  const clearRecovery = (): void => {
    if (recoveryTimer) {
      clearTimeout(recoveryTimer);
      recoveryTimer = null;
    }
  };

  const cancelTurnCheck = (): void => {
    turnCheckSeq += 1;
    const pending = turnCheck;
    turnCheck = null;
    if (pending) {
      try {
        pending.controller.abort();
      } catch {
        // An already aborted controller is harmless.
      }
    }
  };

  const resetVad = (): void => {
    cancelTurnCheck();
    preRollChunks = [];
    preRollBytes = 0;
    utteranceChunks = [];
    utteranceBytes = 0;
    speechStarted = false;
    silenceMs = 0;
    utteranceMs = 0;
    noSpeechMs = 0;
  };

  const stopCapture = (): void => {
    capturing = false;
    resetVad();
  };

  const abortCurrent = (): void => {
    clearRecovery();
    if (controller) {
      try {
        controller.abort();
      } catch {
        // An already aborted controller is harmless.
      }
      controller = null;
    }
  };

  const isStale = (gen: number, ctrl: AbortController): boolean =>
    closed || generation !== gen || ctrl.signal.aborted;

  const finishTurn = (gen: number, ctrl: AbortController): void => {
    if (generation === gen && controller === ctrl) controller = null;
    busy = false;
    capturing = false;
    turnStartedAt = null;
    resetVad();
  };

  const scheduleRecovery = (gen: number, ctrl: AbortController): void => {
    clearRecovery();
    recoveryTimer = setTimeout(() => {
      recoveryTimer = null;
      if (closed || generation !== gen) return;
      if (controller === ctrl) controller = null;
      busy = false;
      capturing = false;
      turnStartedAt = null;
      resetVad();
      sendReady();
    }, ERROR_RECOVERY_MS);
    recoveryTimer.unref?.();
  };

  const failTurn = (
    gen: number,
    ctrl: AbortController,
    code: string,
    message: string,
    error: unknown,
    turnId?: string,
  ): void => {
    logger?.('error', `voice turn failed (${code}): ${errorMessage(error)}`);
    if (isStale(gen, ctrl)) return;
    const durationMs = turnStartedAt !== null ? Math.max(0, Date.now() - turnStartedAt) : undefined;
    emitTrace({
      stage: 'error',
      event: 'error',
      ...(turnId ? { turnId } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      text: message,
      data: { code, message, detail: errorMessage(error) },
    });
    sendJson({ type: 'error', code, message, ...(turnId ? { turnId } : {}) });
    turnStartedAt = null;
    scheduleRecovery(gen, ctrl);
  };

  const updateHistory = (user: string, assistant: string): void => {
    const limit = Math.max(0, Math.floor(settings.historyTurns));
    if (limit === 0) {
      history.length = 0;
      return;
    }
    // Keep the prompt prefix stable for remote LLM prompt caching: a sliding
    // window shifts the oldest turn out of the prefix every turn and
    // invalidates the cache from the start of history. When full, clear the
    // whole history instead so only the system prompt stays cached and the
    // current user message is evaluated.
    if (history.length >= limit) history.length = 0;
    history.push({ user, assistant });
  };

  const buildMessages = (transcript: string, systemPrompt: string): ILlmMessage[] => {
    const messages: ILlmMessage[] = [];
    if (systemPrompt.trim()) {
      messages.push({ role: 'system', content: systemPrompt });
    }
    for (const turn of history) {
      messages.push({ role: 'user', content: turn.user });
      messages.push({ role: 'assistant', content: turn.assistant });
    }
    messages.push({ role: 'user', content: transcript });
    return messages;
  };

  const buildPrompt = (
    entities: readonly IHaEntity[],
    toolsAvailable: boolean,
  ): { systemPrompt: string; states: string } => {
    const basePrompt = settings.llm.systemPrompt;
    if (!entities.length) return { systemPrompt: basePrompt, states: '' };
    const { devices, states } = renderVoicePromptContext(entities);
    const parts: string[] = [];
    if (basePrompt.trim()) parts.push(basePrompt);
    parts.push(`Устройства (имя | зона):\n${devices}`);
    parts.push(
      toolsAvailable
        ? `${VOICE_CONTEXT_INSTRUCTION} ${VOICE_TOOLS_INSTRUCTION}`
        : VOICE_CONTEXT_INSTRUCTION,
    );
    return { systemPrompt: parts.join('\n\n'), states };
  };

  const loadTurnEntities = async (): Promise<IHaEntity[]> => {
    try {
      if (typeof deps.loadEntities !== 'function') return [];
      const loaded = await deps.loadEntities();
      return Array.isArray(loaded) ? loaded : [];
    } catch (error) {
      logger?.('warn', `voice entities load failed: ${errorMessage(error)}`);
      return [];
    }
  };

  const toolDefinitions = (entities: readonly IHaEntity[]): Array<Record<string, unknown>> => {
    if (!settings.llm.toolsEnabled) return [];
    const entityDomains: Set<string> | null = entities.length > 0
      ? new Set(entities.map(entity => entity.domain))
      : null;
    const available = entityDomains
      ? VOICE_LLM_TOOLS.filter(tool => tool.domains.some(domain => entityDomains.has(domain)))
      : VOICE_LLM_TOOLS;
    return available.map(tool => ({
      type: 'function',
      function: {
        name: tool.alias,
        description: tool.description,
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            area: { type: 'string' },
            ...tool.extra,
          },
        },
      },
    }));
  };

  const generateAnswer = async (
    transcript: string,
    gen: number,
    ctrl: AbortController,
    turnId: string,
  ): Promise<{ answer: string; userContent: string }> => {
    const entities = await loadTurnEntities();
    if (isStale(gen, ctrl)) throw new Error('cancelled');
    const tools = toolDefinitions(entities);
    const { systemPrompt, states } = buildPrompt(entities, tools.length > 0);
    const userContent = states
      ? `Актуальные показания датчиков: ${states}\n${transcript}`
      : transcript;
    const messages = buildMessages(userContent, systemPrompt);
    const availableToolNames = new Set<string>();
    for (const tool of tools) {
      const fn = isRecord(tool.function) ? tool.function : null;
      const alias = fn && typeof fn.name === 'string' ? fn.name : '';
      if (!alias) continue;
      availableToolNames.add(alias);
      const realName = VOICE_LLM_ALIAS_TO_NAME[alias];
      if (realName) availableToolNames.add(realName);
    }
    let textCallSeq = 0;
    const startedAt = Date.now();
    let toolCallsCount = 0;
    emitTrace({
      stage: 'llm',
      event: 'llm.start',
      turnId,
      data: {
        provider: settings.llm.provider,
        model: settings.llm.model,
        toolsEnabled: settings.llm.toolsEnabled,
        tools: tools.length,
        entities: entities.length,
      },
    });

    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        const response = await providers.llm.chat(messages, tools, ctrl.signal);
        if (isStale(gen, ctrl)) throw new Error('cancelled');

        let toolCalls = response.toolCalls;
        let synthesizedCall = false;
        if (settings.llm.toolsEnabled && toolCalls.length === 0) {
          const parsedCall = parseTextToolCall(response.content, availableToolNames);
          if (parsedCall) {
            textCallSeq += 1;
            synthesizedCall = true;
            toolCalls = [{
              id: `text_call_${textCallSeq}`,
              type: 'function',
              function: {
                name: parsedCall.name,
                arguments: JSON.stringify(parsedCall.arguments),
              },
            }];
          }
        }

        if (toolCalls.length > 0 && settings.llm.toolsEnabled) {
          toolCallsCount += toolCalls.length;
          messages.push({
            role: 'assistant',
            content: synthesizedCall ? null : response.content || null,
            tool_calls: toolCalls,
          });
          for (const toolCall of toolCalls) {
            const args = normalizeToolArguments(parseToolArguments(toolCall.function.arguments));
            const alias = toolCall.function.name;
            const name = VOICE_LLM_ALIAS_TO_NAME[alias] ?? alias;
            let areaRejected = false;
            if (entities.length > 0 && typeof args.area === 'string') {
              const area = args.area.trim();
              if (area && !isWildcardArea(area)) {
                if (!isTextMentionedInText(area, transcript)) {
                  delete args.area;
                } else {
                  const areaMatched = filterTargets(entities, args);
                  if (!areaMatched.some(entity => matchesEntityText(entity.area, area))) {
                    areaRejected = true;
                  }
                }
              }
            }
            const toolStartedAt = Date.now();
            emitTrace({
              stage: 'tool',
              event: 'tool.call',
              turnId,
              text: name,
              data: { name, alias, arguments: args },
            });
            let result: string;
            let success = true;
            let rejection: string | null = null;
            if (!availableToolNames.has(alias) && !availableToolNames.has(name)) {
              rejection = 'Инструмент недоступен';
            } else if (areaRejected) {
              rejection = 'Устройство не найдено';
            } else if (
              entities.length > 0
              && alias !== 'set_light'
              && name !== 'light__HassLightSet'
              && resolveNameFilter(args.name)
            ) {
              const matched = filterTargets(entities, args);
              if (!matched.length) {
                rejection = 'Устройство не найдено';
              } else if (
                !isBroadcastUtterance(transcript)
                && !matched.some(entity => isEntityMentionedInText(entity, transcript))
              ) {
                rejection = 'Устройство не найдено';
              }
            }
            if (rejection) {
              success = false;
              result = JSON.stringify({
                success: false,
                error: rejection,
              });
            } else {
              try {
                result = await callVoiceTool(name, args, deps);
              } catch (error) {
                success = false;
                result = JSON.stringify({
                  success: false,
                  error: errorMessage(error),
                });
              }
            }
            if (isStale(gen, ctrl)) throw new Error('cancelled');
            if (success) {
              try {
                const parsed: unknown = JSON.parse(result);
                if (isRecord(parsed) && parsed.success === false) success = false;
              } catch {
                // A non-JSON tool result is treated as successful.
              }
            }
            emitTrace({
              stage: 'tool',
              event: 'tool.result',
              turnId,
              durationMs: Date.now() - toolStartedAt,
              text: result,
              data: { name, success, result },
            });
            messages.push({
              role: 'tool',
              tool_call_id: toolCall.id,
              name: alias,
              content: compactToolResult(result, success),
            });
          }
          continue;
        }

        const content = response.content.trim();
        const answer = content
          ? clampSpokenAnswer(content) || FALLBACK_DONE_TEXT
          : round === 0 && toolCallsCount === 0
            ? FALLBACK_UNKNOWN_COMMAND_TEXT
            : FALLBACK_DONE_TEXT;
        emitTrace({
          stage: 'llm',
          event: 'llm.done',
          turnId,
          durationMs: Date.now() - startedAt,
          text: answer,
          data: {
            provider: settings.llm.provider,
            model: settings.llm.model,
            toolRounds: round + 1,
            toolCalls: toolCallsCount,
          },
        });
        return { answer, userContent };
      }

      emitTrace({
        stage: 'llm',
        event: 'llm.done',
        turnId,
        durationMs: Date.now() - startedAt,
        text: FALLBACK_DONE_TEXT,
        data: {
          provider: settings.llm.provider,
          model: settings.llm.model,
          toolRounds: MAX_TOOL_ROUNDS,
          toolCalls: toolCallsCount,
        },
      });
      return { answer: FALLBACK_DONE_TEXT, userContent };
    } catch (error) {
      if (!isStale(gen, ctrl)) {
        emitTrace({
          stage: 'llm',
          event: 'error',
          turnId,
          durationMs: Date.now() - startedAt,
          data: { message: errorMessage(error) },
        });
      }
      throw error;
    }
  };

  const speakAnswer = async (
    text: string,
    gen: number,
    ctrl: AbortController,
    turnId: string,
  ): Promise<void> => {
    const fragments = splitForSpeech(text);
    if (!fragments.length) return;

    const startedAt = Date.now();
    let sentAudioMs = 0;
    let totalBytes = 0;
    let chunks = 0;
    let sampleRate = settings.tts.sampleRate || 24_000;
    audioTrace = { turnId, bytes: 0, chunks: 0, sampleRate };
    emitTrace({
      stage: 'tts',
      event: 'tts.start',
      turnId,
      data: {
        provider: settings.tts.provider,
        model: settings.tts.model,
        voice: settings.tts.voice,
        sampleRate: settings.tts.sampleRate,
        ttsOutput,
      },
    });

    let synthDone = false;
    let synthError: unknown = null;
    let sampleRateKnown = false;
    const queue: Buffer[] = [];
    let queuedBytes = 0;
    const waiters = new Set<() => void>();
    const notify = (): void => {
      const pending = [...waiters];
      waiters.clear();
      for (const wake of pending) wake();
    };
    const waitForChange = (signal: AbortSignal): Promise<void> =>
      new Promise<void>(resolve => {
        if (signal.aborted) {
          resolve();
          return;
        }
        const wake = (): void => {
          waiters.delete(wake);
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = (): void => {
          waiters.delete(wake);
          resolve();
        };
        waiters.add(wake);
        signal.addEventListener('abort', onAbort, { once: true });
      });

    const producer = (async () => {
      try {
        for (const fragment of fragments) {
          if (isStale(gen, ctrl)) return;
          const result = await providers.tts.synthesize(fragment, ctrl.signal);
          if (isStale(gen, ctrl)) return;
          if (!result.pcm.length) continue;

          if (!sampleRateKnown) {
            sampleRate = Number.isFinite(result.sampleRate) && result.sampleRate > 0
              ? result.sampleRate
              : settings.tts.sampleRate || 24_000;
            sampleRateKnown = true;
            if (audioTrace) audioTrace.sampleRate = sampleRate;
          }
          for (let offset = 0; offset < result.pcm.length; offset += TTS_CHUNK_BYTES) {
            if (isStale(gen, ctrl)) return;
            const chunk = result.pcm.subarray(offset, offset + TTS_CHUNK_BYTES);
            if (!chunk.length) continue;
            queue.push(chunk);
            queuedBytes += chunk.length;
            notify();
          }
        }
      } catch (error) {
        synthError = error;
      } finally {
        synthDone = true;
        notify();
      }
    })();

    try {
      while (true) {
        if (isStale(gen, ctrl)) return;
        if (synthDone && synthError) throw synthError;
        if (synthDone && !sampleRateKnown) return;
        const bufferedMs = sampleRateKnown ? (queuedBytes / 2 / sampleRate) * 1000 : 0;
        if (sampleRateKnown && (synthDone || bufferedMs >= TTS_PREBUFFER_MS)) break;
        await waitForChange(ctrl.signal);
      }
      if (isStale(gen, ctrl)) return;

      const streamStartedAt = Date.now();
      sendJson({ type: 'tts_start', sampleRate, turnId });

      while (true) {
        if (isStale(gen, ctrl)) return;
        let chunk: Buffer | undefined;
        while (queue.length) {
          const next = queue.shift()!;
          queuedBytes -= next.length;
          if (next.length) {
            chunk = next;
            break;
          }
        }
        if (!chunk) {
          if (synthError) throw synthError;
          if (synthDone) break;
          await waitForChange(ctrl.signal);
          continue;
        }
        const chunkMs = (chunk.length / 2 / sampleRate) * 1000;
        const targetSentMs = sentAudioMs + chunkMs - TTS_PACING_LEAD_MS;
        if (targetSentMs > 0) {
          const elapsed = Date.now() - streamStartedAt;
          const waitMs = targetSentMs - elapsed;
          if (waitMs > 0) await sleep(waitMs, ctrl.signal);
        }
        if (isStale(gen, ctrl)) return;
        sendBinary(chunk);
        totalBytes += chunk.length;
        chunks += 1;
        sentAudioMs += chunkMs;
        await sleep(TTS_MIN_SEND_INTERVAL_MS, ctrl.signal);
        if (isStale(gen, ctrl)) return;
      }

      await producer;
      if (isStale(gen, ctrl)) return;
      emitTrace({
        stage: 'tts',
        event: 'tts.done',
        turnId,
        durationMs: Date.now() - startedAt,
        bytes: totalBytes,
        data: {
          provider: settings.tts.provider,
          model: settings.tts.model,
          voice: settings.tts.voice,
          sampleRate,
          ttsOutput,
          chunks,
          fragments: fragments.length,
        },
      });
    } catch (error) {
      if (!isStale(gen, ctrl)) {
        emitTrace({
          stage: 'tts',
          event: 'error',
          turnId,
          durationMs: Date.now() - startedAt,
          data: { message: errorMessage(error) },
        });
      }
      throw error;
    } finally {
      flushAudioTrace();
    }
  };

  const sendAnswer = (text: string, turnId: string): void => {
    sendJson({ type: 'answer', text, tts: ttsOutput, turnId });
  };

  const finishSpokenTurn = async (
    text: string,
    gen: number,
    ctrl: AbortController,
    turnId: string,
  ): Promise<void> => {
    sendAnswer(text, turnId);
    if (ttsOutput === 'hub') {
      try {
        await speakAnswer(text, gen, ctrl, turnId);
      } catch (error) {
        if (isStale(gen, ctrl)) return;
        failTurn(gen, ctrl, 'tts_error', FALLBACK_TURN_ERROR, error, turnId);
        return;
      }
      if (isStale(gen, ctrl)) return;
    }
    sendJson({ type: 'tts_end', turnId });
    finishTurn(gen, ctrl);
  };

  const runPlannedTurn = async (
    plan: IWildcardPlan,
    transcript: string,
    gen: number,
    ctrl: AbortController,
    turnId: string,
  ): Promise<void> => {
    const startedAt = Date.now();
    emitTrace({
      stage: 'tool',
      event: 'tool.call',
      turnId,
      text: plan.tool,
      data: { name: plan.tool, alias: 'planned', arguments: plan.args },
    });
    let result: string;
    let success = true;
    try {
      result = await callVoiceTool(plan.tool, plan.args, deps);
    } catch (error) {
      success = false;
      result = JSON.stringify({ success: false, error: errorMessage(error) });
    }
    if (isStale(gen, ctrl)) return;
    if (success) {
      try {
        const parsed: unknown = JSON.parse(result);
        if (isRecord(parsed) && parsed.success === false) success = false;
      } catch {
        // A non-JSON tool result is treated as successful.
      }
    }
    emitTrace({
      stage: 'tool',
      event: 'tool.result',
      turnId,
      durationMs: Date.now() - startedAt,
      text: result,
      data: { name: plan.tool, success, result },
    });
    const answer = success ? FALLBACK_DONE_TEXT : FALLBACK_PLANNED_ERROR;
    emitTrace({
      stage: 'llm',
      event: 'llm.done',
      turnId,
      durationMs: Date.now() - startedAt,
      text: answer,
      data: {
        provider: settings.llm.provider,
        model: settings.llm.model,
        toolRounds: 0,
        toolCalls: 1,
        planned: true,
      },
    });
    updateHistory(transcript, answer);
    await finishSpokenTurn(answer, gen, ctrl, turnId);
  };

  const runTurn = async (
    transcript: string,
    gen: number,
    ctrl: AbortController,
    turnId: string,
  ): Promise<void> => {
    if (settings.llm.toolsEnabled) {
      const plan = planWildcardCommand(transcript);
      if (plan) {
        await runPlannedTurn(plan, transcript, gen, ctrl, turnId);
        return;
      }
    }
    let answer: string;
    let userContent: string;
    try {
      ({ answer, userContent } = await generateAnswer(transcript, gen, ctrl, turnId));
    } catch (error) {
      if (isStale(gen, ctrl)) return;
      failTurn(gen, ctrl, 'llm_error', FALLBACK_TURN_ERROR, error, turnId);
      return;
    }
    if (isStale(gen, ctrl)) return;
    updateHistory(userContent, answer);
    await finishSpokenTurn(answer, gen, ctrl, turnId);
  };

  const startTurn = (transcript: string, gen: number, ctrl: AbortController, turnId: string): void => {
    void runTurn(transcript, gen, ctrl, turnId);
  };

  const finalizeUtterance = (): void => {
    if (!utteranceChunks.length) {
      resetVad();
      return;
    }
    const pcm = Buffer.concat(utteranceChunks);
    const frames = captureFrames;
    const receivedBytes = captureBytes;
    const activated = activatedAt;
    const audioMs = Math.round((pcm.length / 2 / INPUT_SAMPLE_RATE) * 1000);
    resetVad();
    capturing = false;
    busy = true;
    const gen = generation;
    const ctrl = new AbortController();
    controller = ctrl;
    const turnId = nextTurnId();
    turnStartedAt = Date.now();
    activatedAt = null;
    captureFrames = 0;
    captureBytes = 0;
    emitTrace({
      stage: 'input',
      event: 'utterance',
      turnId,
      bytes: pcm.length,
      durationMs: activated !== null ? Math.max(0, Date.now() - activated) : audioMs,
      data: { frames, receivedBytes, audioMs, sampleRate: INPUT_SAMPLE_RATE },
    });

    void (async () => {
      let transcript = '';
      const asrStartedAt = Date.now();
      emitTrace({
        stage: 'asr',
        event: 'asr.start',
        turnId,
        bytes: pcm.length,
        data: { sampleRate: INPUT_SAMPLE_RATE },
      });
      try {
        transcript = await providers.asr.transcribe(pcm, INPUT_SAMPLE_RATE, ctrl.signal);
      } catch (error) {
        if (isStale(gen, ctrl)) return;
        emitTrace({
          stage: 'asr',
          event: 'error',
          turnId,
          durationMs: Date.now() - asrStartedAt,
          data: { message: errorMessage(error) },
        });
        failTurn(gen, ctrl, 'asr_error', FALLBACK_ASR_ERROR, error, turnId);
        return;
      }
      if (isStale(gen, ctrl)) return;
      const trimmed = transcript.trim();
      emitTrace({
        stage: 'asr',
        event: 'asr.done',
        turnId,
        durationMs: Date.now() - asrStartedAt,
        text: trimmed,
      });
      if (!trimmed) {
        await finishSpokenTurn(FALLBACK_ASR_TEXT, gen, ctrl, turnId);
        return;
      }
      if (isCancelPhrase(trimmed)) {
        emitTrace({ stage: 'input', event: 'cancel', turnId, text: trimmed });
        sendJson({ type: 'answer', text: '', tts: 'none', turnId });
        sendJson({ type: 'tts_end', turnId });
        finishTurn(gen, ctrl);
        return;
      }
      sendJson({ type: 'request', text: trimmed, turnId });
      startTurn(trimmed, gen, ctrl, turnId);
    })();
  };

  const startTurnCheck = (): void => {
    if (turnCheck) return;
    const checkTurn = providers.asr.checkTurn;
    if (!checkTurn) {
      finalizeUtterance();
      return;
    }
    if (utteranceMs >= settings.vad.maxUtteranceMs) {
      finalizeUtterance();
      return;
    }
    if (!utteranceChunks.length) {
      finalizeUtterance();
      return;
    }
    const snapshot = Buffer.concat(utteranceChunks);
    const token = turnCheckSeq + 1;
    turnCheckSeq = token;
    const checkController = new AbortController();
    turnCheck = { token, controller: checkController };
    const gen = generation;
    void (async () => {
      let result: ITurnCheckResult | null = null;
      try {
        result = await checkTurn(snapshot, INPUT_SAMPLE_RATE, checkController.signal);
      } catch {
        result = null;
      }
      if (closed || generation !== gen) return;
      if (!turnCheck || turnCheck.token !== token) return;
      turnCheck = null;
      if (!capturing || busy) return;
      if (result && result.complete === false) {
        silenceMs = 0;
        if (utteranceMs >= settings.vad.maxUtteranceMs) finalizeUtterance();
        return;
      }
      finalizeUtterance();
    })();
  };

  const onSpeechEnd = (): void => {
    if (closed || busy || !capturing) return;
    if (!speechStarted) {
      if (preRollChunks.length === 0) return;
      speechStarted = true;
      utteranceChunks = [...preRollChunks];
      utteranceBytes = preRollBytes;
      utteranceMs = (utteranceBytes / 2 / INPUT_SAMPLE_RATE) * 1000;
      preRollChunks = [];
      preRollBytes = 0;
      silenceMs = 0;
      emitTrace({
        stage: 'vad',
        event: 'speech_start',
        bytes: utteranceBytes,
        data: {
          threshold: settings.vad.threshold,
          audioMs: Math.round(utteranceMs),
          hint: true,
        },
      });
    }
    if (!utteranceChunks.length) return;
    if (providers.asr.checkTurn) startTurnCheck();
    else finalizeUtterance();
  };

  const onBinary = (buffer: Buffer): void => {
    if (closed || busy || !capturing) return;
    if (!buffer.length) return;
    const pcm = buffer.length % 2 === 0 ? buffer : buffer.subarray(0, buffer.length - 1);
    if (!pcm.length) return;
    captureFrames += 1;
    captureBytes += pcm.length;

    const frameMs = (pcm.length / 2 / INPUT_SAMPLE_RATE) * 1000;
    const hasSpeech = computeRms(pcm) >= settings.vad.threshold;

    if (!speechStarted) {
      if (hasSpeech) {
        speechStarted = true;
        utteranceChunks = [...preRollChunks, pcm];
        utteranceBytes = preRollBytes + pcm.length;
        preRollChunks = [];
        preRollBytes = 0;
        utteranceMs = (utteranceBytes / 2 / INPUT_SAMPLE_RATE) * 1000;
        silenceMs = 0;
        emitTrace({
          stage: 'vad',
          event: 'speech_start',
          bytes: utteranceBytes,
          data: {
            threshold: settings.vad.threshold,
            audioMs: Math.round(utteranceMs),
          },
        });
        if (utteranceMs >= settings.vad.maxUtteranceMs) finalizeUtterance();
        return;
      }
      preRollChunks.push(pcm);
      preRollBytes += pcm.length;
      const maxPreRollBytes = Math.round((PRE_ROLL_MS / 1000) * INPUT_SAMPLE_RATE * 2);
      while (preRollBytes > maxPreRollBytes && preRollChunks.length) {
        const first = preRollChunks[0]!;
        const excess = preRollBytes - maxPreRollBytes;
        if (first.length <= excess) {
          preRollChunks.shift();
          preRollBytes -= first.length;
        } else {
          preRollChunks[0] = first.subarray(excess);
          preRollBytes -= excess;
        }
      }
      noSpeechMs += frameMs;
      if (noSpeechMs > settings.vad.maxUtteranceMs) resetVad();
      return;
    }

    utteranceChunks.push(pcm);
    utteranceBytes += pcm.length;
    utteranceMs += frameMs;

    if (turnCheck) {
      if (hasSpeech) {
        cancelTurnCheck();
        silenceMs = 0;
      } else {
        silenceMs += frameMs;
      }
      if (utteranceMs >= settings.vad.maxUtteranceMs) {
        cancelTurnCheck();
        finalizeUtterance();
      }
      return;
    }

    if (hasSpeech) silenceMs = 0;
    else silenceMs += frameMs;

    if (utteranceMs >= settings.vad.maxUtteranceMs) {
      finalizeUtterance();
      return;
    }
    if (silenceMs >= settings.vad.silenceMs) {
      if (providers.asr.checkTurn) startTurnCheck();
      else finalizeUtterance();
    }
  };

  const onActivate = (): void => {
    generation += 1;
    abortCurrent();
    busy = false;
    stopCapture();
    capturing = true;
    activatedAt = Date.now();
    captureFrames = 0;
    captureBytes = 0;
    turnStartedAt = null;
    emitTrace({ stage: 'input', event: 'activate' });
    sendJson({ type: 'listening' });
  };

  const onCancel = (): void => {
    emitTrace({ stage: 'input', event: 'cancel' });
    generation += 1;
    abortCurrent();
    busy = false;
    stopCapture();
    activatedAt = null;
    captureFrames = 0;
    captureBytes = 0;
    turnStartedAt = null;
    sendReady();
  };

  const onText = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    generation += 1;
    abortCurrent();
    busy = true;
    stopCapture();
    const gen = generation;
    const ctrl = new AbortController();
    controller = ctrl;
    const turnId = nextTurnId();
    activatedAt = null;
    captureFrames = 0;
    captureBytes = 0;
    turnStartedAt = Date.now();
    emitTrace({ stage: 'input', event: 'text', turnId, text: trimmed });
    if (isCancelPhrase(trimmed)) {
      emitTrace({ stage: 'input', event: 'cancel', turnId, text: trimmed });
      sendJson({ type: 'answer', text: '', tts: 'none', turnId });
      sendJson({ type: 'tts_end', turnId });
      finishTurn(gen, ctrl);
      return;
    }
    sendJson({ type: 'request', text: trimmed, turnId });
    startTurn(trimmed, gen, ctrl, turnId);
  };

  const onJsonMessage = (raw: string): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return;
    if (parsed.type === 'activate') onActivate();
    else if (parsed.type === 'cancel') onCancel();
    else if (parsed.type === 'speech_end') onSpeechEnd();
    else if (parsed.type === 'text' && typeof parsed.text === 'string') onText(parsed.text);
  };

  const onMessage = (data: RawData, isBinary: boolean): void => {
    const buffer = rawDataToBuffer(data);
    if (isBinary) {
      onBinary(buffer);
      return;
    }
    onJsonMessage(buffer.toString('utf8'));
  };

  const onClose = (): void => {
    if (closed) return;
    closed = true;
    generation += 1;
    abortCurrent();
    stopCapture();
    flushAudioTrace();
    busy = false;
    turnStartedAt = null;
  };

  client.on('message', onMessage);
  client.on('close', onClose);
  client.on('error', onClose);

  sendReady();

  return {
    close: () => {
      if (closed) return;
      closed = true;
      generation += 1;
      abortCurrent();
      stopCapture();
      busy = false;
      client.off('message', onMessage);
      client.off('close', onClose);
      client.off('error', onClose);
    },
    reload: ({ settings: nextSettings, providers: nextProviders, profile: nextProfile }) => {
      settings = nextSettings;
      providers = nextProviders;
      profile = nextProfile;
      ttsOutput = nextSettings.tts.output;
      if (closed) return;
      sendReady();
    },
  };
};
