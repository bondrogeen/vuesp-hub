import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { chmod, copyFile, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';

import {
  VOICE_MODEL_CATALOG,
  type IVoiceModelCatalogEntry,
  type IVoiceModelInstalled,
  type IVoiceModelOperation,
  type IVoiceModelsCatalog,
  type IVoiceSystemInfo,
  type TVoiceModelEngine,
  type TVoiceModelKind,
  type TVoiceModelPrice,
} from '@root/shared/voiceModels.ts';
import type { IVoiceSettingsFacade } from './settings.ts';
import { resolveVoicePaths } from './voicePaths.ts';

const MB = 1024 * 1024;
const BUILTIN_CATALOG_UPDATED_AT = '2026-12-26T00:00:00.000Z';
const MAX_OPERATIONS = 100;
const OLLAMA_SHORT_TIMEOUT_MS = 3_000;
const CATALOG_TIMEOUT_MS = 10_000;
const COMMAND_TIMEOUT_MS = 120_000;

export class VoiceModelError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, message: string, code?: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'VoiceModelError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ICommandResult {
  code: number;
  stdout: string;
  stderr: string;
}

export type TCommandRunner = (
  command: string,
  args: string[],
  options?: { timeoutMs?: number },
) => Promise<ICommandResult>;

export interface IVoiceModelManagerOptions {
  dataDirectory?: string;
  settings: IVoiceSettingsFacade;
  modelsDir?: string;
  keshaEngine?: string;
  keshaCache?: string;
  stateDir?: string;
  ollamaUrl?: string;
  catalogUrl?: string;
  maxUploadBytes?: number;
  runCommand?: TCommandRunner;
}

export interface IInstallCatalogOptions {
  acceptLicense?: boolean;
}

export interface IInstallFromUrlInput {
  url: string;
  token?: string;
  id?: string;
  name?: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  acceptLicense?: boolean;
}

export interface IUploadModelMeta {
  id?: string;
  name?: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  filename?: string;
  acceptLicense?: boolean;
  totalBytes?: number;
}

export interface IImportModelInput {
  path: string;
  id?: string;
  name?: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  licenseName?: string;
  acceptLicense?: boolean;
}

export interface IUploadModelResult {
  operation: IVoiceModelOperation;
  installed: IVoiceModelInstalled;
}

export interface IVoiceModelManager {
  catalog(): IVoiceModelsCatalog;
  refreshCatalog(): Promise<IVoiceModelsCatalog>;
  listInstalled(): Promise<IVoiceModelInstalled[]>;
  systemInfo(): Promise<IVoiceSystemInfo>;
  installCatalogEntry(id: string, options?: IInstallCatalogOptions): Promise<IVoiceModelOperation>;
  installFromUrl(input: IInstallFromUrlInput): Promise<IVoiceModelOperation>;
  uploadModel(stream: NodeJS.ReadableStream, meta: IUploadModelMeta): Promise<IUploadModelResult>;
  importModel(input: IImportModelInput): Promise<IVoiceModelOperation>;
  deleteInstalled(id: string): Promise<void>;
  deleteOllamaModel(name: string): Promise<void>;
  ollamaPull(model: string): Promise<IVoiceModelOperation>;
  getOperation(id: string): IVoiceModelOperation | undefined;
  listOperations(): IVoiceModelOperation[];
}

interface ICustomModelState {
  id: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  name: string;
  modelId: string;
  dir?: string;
  path?: string;
  installedAt?: string;
  licenseName?: string;
  voices?: string[];
  ollamaName?: string;
  base?: boolean;
}

interface IVoiceModelsStateFile {
  acceptedLicenses: Record<string, { acceptedAt: string; licenseName: string }>;
  customModels: Record<string, ICustomModelState>;
  catalogCache?: { entries: IVoiceModelCatalogEntry[]; updatedAt: string; source: 'remote' | 'merged' };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isHttpUrl = (value: unknown): value is string =>
  typeof value === 'string' && /^https?:\/\//i.test(value.trim());

const safeDirNamePattern = /^[A-Za-z0-9._-]+$/;
const isSafeDirName = (value: string): boolean =>
  safeDirNamePattern.test(value) && value !== '.' && value !== '..';

const isSafeRelativePath = (value: string): boolean => {
  if (!value || value.includes('\0') || value.includes('\\')) return false;
  if (value.startsWith('/') || /^[A-Za-z]:\//.test(value)) return false;
  const parts = value.split('/');
  return parts.every(part => part !== '' && part !== '.' && part !== '..');
};

const isHexSha256 = (value: string): boolean => /^[a-fA-F0-9]{64}$/.test(value);

const slug = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const defaultRunCommand: TCommandRunner = (command, args, options) =>
  new Promise<ICommandResult>(resolve => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let finished = false;
    const timer = options?.timeoutMs
      ? setTimeout(() => {
          if (finished) return;
          finished = true;
          try {
            child.kill('SIGKILL');
          } catch {
            // Ignore kill failures.
          }
          resolve({ code: -1, stdout, stderr: `${stderr}\ncommand timed out after ${options.timeoutMs}ms`.trim() });
        }, options.timeoutMs)
      : undefined;
    child.stdout?.on('data', chunk => {
      stdout += Buffer.from(chunk).toString('utf8');
    });
    child.stderr?.on('data', chunk => {
      stderr += Buffer.from(chunk).toString('utf8');
    });
    child.on('error', error => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: error.message });
    });
    child.on('close', code => {
      if (finished) return;
      finished = true;
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });

const listFilesRecursive = (directory: string, base = '', depth = 0): string[] => {
  if (depth > 20) return [];
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries) {
    const relative = base ? `${base}/${entry.name}` : entry.name;
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) files.push(...listFilesRecursive(absolute, relative, depth + 1));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
};

const directorySize = (directory: string, depth = 0): number => {
  if (depth > 20) return 0;
  let total = 0;
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += directorySize(absolute, depth + 1);
    else if (entry.isFile()) {
      try {
        total += statSync(absolute).size;
      } catch {
        // Ignore unreadable files.
      }
    }
  }
  return total;
};

const assertNoSymlinks = (directory: string, depth = 0): void => {
  if (depth > 20) throw new VoiceModelError(400, 'Archive directory nesting is too deep');
  let entries;
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new VoiceModelError(400, 'Archive contains a symbolic link');
    if (entry.isDirectory()) assertNoSymlinks(absolute, depth + 1);
  }
};

const safeArchiveEntry = (name: string): boolean => {
  const cleaned = name.replace(/^\.\//, '');
  if (!cleaned) return true;
  if (cleaned.startsWith('/') || cleaned.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(cleaned) || cleaned.includes('\0')) {
    return false;
  }
  return !cleaned.split(/[\\/]+/).includes('..');
};

const isOnnxFile = (value: string): boolean => value.endsWith('.onnx') && !value.endsWith('.onnx.json');

const detectModelFiles = (files: string[]): { kind: TVoiceModelKind; engine: TVoiceModelEngine } | null => {
  const lower = files.map(file => file.toLowerCase());
  const basenames = lower.map(file => path.posix.basename(file));
  const hasEncoder = basenames.some(name => name.includes('encoder') && name.endsWith('.onnx'));
  const hasDecoder = basenames.some(name => name.includes('decoder') && name.endsWith('.onnx'));
  const hasJoiner = basenames.some(name => name.includes('joiner') && name.endsWith('.onnx'));
  const hasTokensTxt = basenames.some(name => name.endsWith('tokens.txt'));
  if (hasEncoder && hasDecoder && hasJoiner && hasTokensTxt) return { kind: 'asr', engine: 'sherpa' };
  if (hasEncoder && hasDecoder && basenames.some(name => name.includes('tokens') && name.endsWith('.txt'))) {
    return { kind: 'asr', engine: 'whisper' };
  }
  const onnxFiles = files.filter(file => isOnnxFile(path.posix.basename(file).toLowerCase()));
  if (onnxFiles.some(file => files.includes(`${file}.json`))) return { kind: 'tts', engine: 'piper' };
  if (lower.some(file => file.endsWith('.gguf'))) return { kind: 'llm', engine: 'llama.cpp' };
  return null;
};

const validateModelDirectory = (directory: string, kind: TVoiceModelKind, engine: TVoiceModelEngine): boolean => {
  const files = listFilesRecursive(directory);
  const lower = files.map(file => file.toLowerCase());
  const basenames = lower.map(file => path.posix.basename(file));
  if (kind === 'asr') {
    if (engine === 'whisper') {
      return basenames.some(name => name.includes('encoder') && name.endsWith('.onnx'))
        && basenames.some(name => name.includes('decoder') && name.endsWith('.onnx'))
        && basenames.some(name => name.includes('tokens') && name.endsWith('.txt'));
    }
    if (engine === 'sherpa') {
      return basenames.includes('tokens.txt')
        && basenames.some(name => name.includes('encoder') && name.endsWith('.onnx'))
        && basenames.some(name => name.includes('decoder') && name.endsWith('.onnx'))
        && basenames.some(name => name.includes('joiner') && name.endsWith('.onnx'));
    }
    return false;
  }
  if (kind === 'tts') {
    if (engine === 'piper') {
      return files.some(file => files.includes(`${file}.json`) && isOnnxFile(path.posix.basename(file)));
    }
    if (engine === 'gigaedge') {
      return files.includes('config.yaml') && files.some(file => file.startsWith('models/') || file.startsWith('text/'));
    }
    return false;
  }
  if (kind === 'llm') {
    if (engine === 'ollama' || engine === 'llama.cpp' || engine === 'openai-compatible') {
      return lower.some(file => file.endsWith('.gguf'));
    }
    return false;
  }
  return false;
};

const validateCatalogEntry = (raw: unknown): IVoiceModelCatalogEntry => {
  if (!isRecord(raw)) throw new Error('catalog entry must be an object');
  const id = raw.id;
  if (typeof id !== 'string' || !/^[a-z0-9._-]+$/.test(id) || !isSafeDirName(id)) {
    throw new Error('invalid catalog id');
  }
  const kinds: TVoiceModelKind[] = ['asr', 'tts', 'llm'];
  const engines: TVoiceModelEngine[] = ['sherpa', 'whisper', 'piper', 'gigaedge', 'ollama', 'llama.cpp', 'openai-compatible'];
  const prices: TVoiceModelPrice[] = ['free', 'paid', 'byol'];
  if (typeof raw.kind !== 'string' || !kinds.includes(raw.kind as TVoiceModelKind)) throw new Error(`invalid kind for ${id}`);
  if (typeof raw.engine !== 'string' || !engines.includes(raw.engine as TVoiceModelEngine)) throw new Error(`invalid engine for ${id}`);
  if (typeof raw.price !== 'string' || !prices.includes(raw.price as TVoiceModelPrice)) throw new Error(`invalid price for ${id}`);
  if (typeof raw.name !== 'string' || !raw.name.trim()) throw new Error(`invalid name for ${id}`);
  if (typeof raw.description !== 'string') throw new Error(`invalid description for ${id}`);
  if (!Array.isArray(raw.languages) || raw.languages.some(item => typeof item !== 'string')) {
    throw new Error(`invalid languages for ${id}`);
  }
  if (raw.tags !== undefined && (!Array.isArray(raw.tags) || raw.tags.some(item => typeof item !== 'string'))) {
    throw new Error(`invalid tags for ${id}`);
  }
  if (raw.voices !== undefined && (!Array.isArray(raw.voices) || raw.voices.some(item => typeof item !== 'string'))) {
    throw new Error(`invalid voices for ${id}`);
  }
  if (raw.base !== undefined && typeof raw.base !== 'boolean') throw new Error(`invalid base flag for ${id}`);
  if (raw.default !== undefined && typeof raw.default !== 'boolean') throw new Error(`invalid default flag for ${id}`);
  if (!isRecord(raw.license) || typeof raw.license.name !== 'string') throw new Error(`invalid license for ${id}`);
  if (!['yes', 'no', 'check'].includes(String(raw.license.commercial))) throw new Error(`invalid license commercial for ${id}`);
  if (raw.license.url !== undefined && !isHttpUrl(raw.license.url)) throw new Error(`invalid license url for ${id}`);
  if (raw.license.requiresAcceptance !== undefined && typeof raw.license.requiresAcceptance !== 'boolean') {
    throw new Error(`invalid license acceptance flag for ${id}`);
  }
  if (raw.license.notes !== undefined && typeof raw.license.notes !== 'string') {
    throw new Error(`invalid license notes for ${id}`);
  }
  if (raw.sizeBytes !== undefined && (typeof raw.sizeBytes !== 'number' || !Number.isFinite(raw.sizeBytes) || raw.sizeBytes < 0)) {
    throw new Error(`invalid sizeBytes for ${id}`);
  }
  if (raw.purchaseUrl !== undefined && !isHttpUrl(raw.purchaseUrl)) throw new Error(`invalid purchaseUrl for ${id}`);
  if (raw.modelId !== undefined && typeof raw.modelId !== 'string') throw new Error(`invalid modelId for ${id}`);
  if (!isRecord(raw.source) || typeof raw.source.type !== 'string') throw new Error(`invalid source for ${id}`);
  const source = raw.source;
  if (source.type === 'archive') {
    if (!isHttpUrl(source.url)) throw new Error(`invalid archive url for ${id}`);
    if (typeof source.installDir !== 'string' || !isSafeDirName(source.installDir)) throw new Error(`invalid installDir for ${id}`);
    if (source.sha256 !== undefined && (typeof source.sha256 !== 'string' || !isHexSha256(source.sha256))) {
      throw new Error(`invalid sha256 for ${id}`);
    }
    if (source.stripRoot !== undefined && typeof source.stripRoot !== 'boolean') throw new Error(`invalid stripRoot for ${id}`);
  } else if (source.type === 'files') {
    if (!Array.isArray(source.files) || source.files.length === 0) throw new Error(`invalid files source for ${id}`);
    if (typeof source.installDir !== 'string' || !isSafeDirName(source.installDir)) throw new Error(`invalid installDir for ${id}`);
    for (const file of source.files) {
      if (!isRecord(file) || !isHttpUrl(file.url)) throw new Error(`invalid file url for ${id}`);
      if (typeof file.path !== 'string' || !isSafeRelativePath(file.path)) throw new Error(`unsafe file path for ${id}`);
      if (file.sha256 !== undefined && (typeof file.sha256 !== 'string' || !isHexSha256(file.sha256))) {
        throw new Error(`invalid file sha256 for ${id}`);
      }
    }
  } else if (source.type === 'gigaedge') {
    if (!isHttpUrl(source.engineUrl)) throw new Error(`invalid engineUrl for ${id}`);
    if (typeof source.modelRepo !== 'string' || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(source.modelRepo)) {
      throw new Error(`invalid modelRepo for ${id}`);
    }
    if (typeof source.modelRevision !== 'string' || !/^[A-Za-z0-9._-]+$/.test(source.modelRevision)) {
      throw new Error(`invalid modelRevision for ${id}`);
    }
    if (typeof source.installDir !== 'string' || !isSafeDirName(source.installDir)) throw new Error(`invalid installDir for ${id}`);
  } else if (source.type === 'ollama') {
    if (typeof source.model !== 'string' || !/^[A-Za-z0-9._:/-]+$/.test(source.model)) throw new Error(`invalid ollama model for ${id}`);
  } else if (source.type === 'external') {
    if (source.urlHint !== undefined && !isHttpUrl(source.urlHint)) throw new Error(`invalid urlHint for ${id}`);
  } else {
    throw new Error(`unsupported source type for ${id}`);
  }
  return raw as unknown as IVoiceModelCatalogEntry;
};

const validateCatalogPayload = (payload: unknown): IVoiceModelCatalogEntry[] => {
  const rawEntries: unknown = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.entries)
      ? payload.entries
      : null;
  if (!Array.isArray(rawEntries)) throw new VoiceModelError(502, 'Invalid catalog payload');
  try {
    return rawEntries.map(validateCatalogEntry);
  } catch (error) {
    throw new VoiceModelError(502, `Invalid catalog entry: ${error instanceof Error ? error.message : String(error)}`);
  }
};

const isGigaEdgeSupported = (): boolean => process.platform === 'linux' && process.arch === 'x64';

const assertGigaEdgePlatform = (engine: TVoiceModelEngine): void => {
  if (engine === 'gigaedge' && !isGigaEdgeSupported()) {
    throw new VoiceModelError(
      501,
      'GigaEdge TTS is supported only on linux-x64',
      'UNSUPPORTED_PLATFORM',
    );
  }
};

const isKindEngineAllowed = (kind: TVoiceModelKind, engine: TVoiceModelEngine): boolean => {
  if (kind === 'asr') return engine === 'sherpa' || engine === 'whisper';
  if (kind === 'tts') return engine === 'piper' || engine === 'gigaedge';
  if (kind === 'llm') return engine === 'ollama' || engine === 'llama.cpp';
  return false;
};

const validateOllamaModelName = (name: string): string => {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > 200 || !/^[A-Za-z0-9._:/-]+$/.test(trimmed)) {
    throw new VoiceModelError(400, 'Invalid Ollama model name');
  }
  return trimmed;
};

const readResponseText = async (response: Response): Promise<string> => {
  try {
    return (await response.text()).trim().slice(0, 300);
  } catch {
    return '';
  }
};

const parseNdjson = async (
  stream: ReadableStream<Uint8Array>,
  onRecord: (record: Record<string, unknown>) => void,
): Promise<void> => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const processLine = (line: string): void => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (isRecord(parsed)) onRecord(parsed);
  };
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    for (const line of lines) processLine(line);
  }
  buffer += decoder.decode();
  processLine(buffer);
};

export const createVoiceModelManager = ({
  dataDirectory,
  settings,
  modelsDir,
  keshaEngine,
  keshaCache,
  stateDir,
  ollamaUrl,
  catalogUrl,
  maxUploadBytes,
  runCommand: injectedRunCommand,
}: IVoiceModelManagerOptions): IVoiceModelManager => {
  const resolvedPaths = resolveVoicePaths({
    ...(dataDirectory ? { dataDirectory } : {}),
    ...(modelsDir ? { modelsDir } : {}),
    ...(keshaEngine ? { keshaEngine } : {}),
    ...(keshaCache ? { keshaCache } : {}),
    ...(stateDir ? { stateDir } : {}),
  });
  const resolvedModelsDir = resolvedPaths.modelsDir;
  const resolvedKeshaEngine = resolvedPaths.keshaEngine;
  const resolvedKeshaCache = resolvedPaths.keshaCache;
  const resolvedStateDir = resolvedPaths.stateDir;
  const stateFile = path.join(resolvedStateDir, 'voice-models-state.json');
  const uploadLimit = maxUploadBytes
    ?? (() => {
      const raw = Number(process.env.VUESP_VOICE_MODEL_MAX_UPLOAD_MB ?? '8192');
      return Number.isFinite(raw) && raw > 0 ? Math.round(raw * MB) : 8192 * MB;
    })();
  const runCommand = injectedRunCommand ?? defaultRunCommand;

  let stateCache: IVoiceModelsStateFile | null = null;
  const operations = new Map<string, IVoiceModelOperation>();

  const defaultState = (): IVoiceModelsStateFile => ({
    acceptedLicenses: {},
    customModels: {},
  });

  const readState = (): IVoiceModelsStateFile => {
    if (stateCache) return stateCache;
    try {
      if (!existsSync(stateFile)) {
        stateCache = defaultState();
        return stateCache;
      }
      const parsed: unknown = JSON.parse(readFileSync(stateFile, 'utf8'));
      if (!isRecord(parsed)) {
        stateCache = defaultState();
        return stateCache;
      }
      const acceptedLicenses = isRecord(parsed.acceptedLicenses)
        ? parsed.acceptedLicenses as IVoiceModelsStateFile['acceptedLicenses']
        : {};
      const customModels = isRecord(parsed.customModels)
        ? parsed.customModels as IVoiceModelsStateFile['customModels']
        : {};
      let catalogCache: IVoiceModelsStateFile['catalogCache'];
      if (isRecord(parsed.catalogCache) && Array.isArray(parsed.catalogCache.entries)) {
        try {
          catalogCache = {
            entries: parsed.catalogCache.entries.map(validateCatalogEntry),
            updatedAt: typeof parsed.catalogCache.updatedAt === 'string'
              ? parsed.catalogCache.updatedAt
              : new Date().toISOString(),
            source: parsed.catalogCache.source === 'merged' ? 'merged' : 'remote',
          };
        } catch {
          catalogCache = undefined;
        }
      }
      stateCache = { acceptedLicenses, customModels, ...(catalogCache ? { catalogCache } : {}) };
    } catch {
      stateCache = defaultState();
    }
    return stateCache;
  };

  const saveState = (): void => {
    const state = readState();
    mkdirSync(resolvedStateDir, { recursive: true, mode: 0o700 });
    const temp = `${stateFile}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, stateFile);
      try {
        chmodSync(stateFile, 0o600);
      } catch {
        // Best effort chmod.
      }
    } finally {
      try {
        rmSync(temp, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  };

  const recordAcceptedLicense = (entry: IVoiceModelCatalogEntry): void => {
    if (!entry.license.requiresAcceptance) return;
    const state = readState();
    state.acceptedLicenses[entry.id] = {
      acceptedAt: new Date().toISOString(),
      licenseName: entry.license.name,
    };
    saveState();
  };

  const setCustomMeta = (meta: ICustomModelState): void => {
    const state = readState();
    state.customModels[meta.id] = meta;
    saveState();
  };

  const removeCustomMeta = (id: string): void => {
    const state = readState();
    let changed = false;
    for (const [key, meta] of Object.entries(state.customModels)) {
      if (key === id || meta.id === id) {
        delete state.customModels[key];
        changed = true;
      }
    }
    if (changed) saveState();
  };

  const findCustomMeta = (dirName: string, dirPath: string): ICustomModelState | undefined => {
    const state = readState();
    const direct = state.customModels[dirName];
    if (direct) return direct;
    return Object.values(state.customModels).find(meta =>
      meta.dir === dirPath || meta.dir === dirName || path.basename(meta.dir ?? '') === dirName);
  };

  const normalizeOllamaUrl = (value: string): string => {
    let url = value.trim().replace(/\/+$/, '');
    url = url.replace(/\/v1$/i, '');
    url = url.replace(/\/api$/i, '');
    return url.replace(/\/+$/, '');
  };

  const resolveOllamaUrl = (): string => {
    if (ollamaUrl?.trim()) return normalizeOllamaUrl(ollamaUrl);
    const envUrl = process.env.VUESP_OLLAMA_URL?.trim();
    if (envUrl) return normalizeOllamaUrl(envUrl);
    const llm = settings.get().llm;
    if (llm.provider === 'ollama') return normalizeOllamaUrl(llm.url);
    if (llm.provider === 'openai') {
      try {
        const parsed = new URL(llm.url.trim());
        const host = parsed.hostname.toLowerCase();
        if (
          (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1')
          && parsed.port === '11434'
        ) {
          return 'http://127.0.0.1:11434';
        }
      } catch {
        // Ignore invalid URL.
      }
    }
    return 'http://127.0.0.1:11434';
  };

  const pruneOperations = (): void => {
    if (operations.size <= MAX_OPERATIONS) return;
    for (const [id, op] of operations) {
      if (operations.size <= MAX_OPERATIONS) break;
      if (op.status !== 'running') operations.delete(id);
    }
  };

  const createOperation = (type: IVoiceModelOperation['type'], targetId?: string): IVoiceModelOperation => {
    const operation: IVoiceModelOperation = {
      id: randomUUID(),
      type,
      ...(targetId ? { targetId } : {}),
      status: 'running',
      startedAt: Date.now(),
    };
    operations.set(operation.id, operation);
    pruneOperations();
    return operation;
  };

  const updateOperation = (
    operation: IVoiceModelOperation,
    update: Partial<Pick<IVoiceModelOperation, 'phase' | 'receivedBytes' | 'totalBytes' | 'percent' | 'message'>>,
  ): void => {
    Object.assign(operation, update);
    if (operation.totalBytes && operation.totalBytes > 0 && operation.receivedBytes !== undefined) {
      operation.percent = Math.max(0, Math.min(100, Math.round((operation.receivedBytes / operation.totalBytes) * 1000) / 10));
    }
  };

  const executeOperation = async (
    operation: IVoiceModelOperation,
    runner: (op: IVoiceModelOperation) => Promise<unknown>,
  ): Promise<IVoiceModelOperation> => {
    try {
      operation.result = await runner(operation);
      operation.status = 'done';
      operation.percent = 100;
      operation.finishedAt = Date.now();
    } catch (error) {
      operation.status = 'error';
      operation.error = error instanceof Error ? error.message : String(error);
      operation.finishedAt = Date.now();
      throw error;
    }
    return operation;
  };

  const startBackgroundOperation = async (
    type: IVoiceModelOperation['type'],
    targetId: string | undefined,
    runner: (op: IVoiceModelOperation) => Promise<unknown>,
  ): Promise<IVoiceModelOperation> => {
    const operation = createOperation(type, targetId);
    void executeOperation(operation, runner).catch(() => undefined);
    return operation;
  };

  const ollamaFetch = async (
    endpoint: string,
    init: RequestInit = {},
    timeoutMs = OLLAMA_SHORT_TIMEOUT_MS,
  ): Promise<Response> => {
    try {
      return await fetch(`${resolveOllamaUrl()}${endpoint}`, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new VoiceModelError(502, `Ollama request failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const fetchOllamaTags = async (): Promise<Array<{ name: string; size?: number; modifiedAt?: string }>> => {
    const response = await ollamaFetch('/api/tags', { method: 'GET' });
    if (!response.ok) {
      const body = await readResponseText(response);
      throw new VoiceModelError(502, `Ollama tags failed: HTTP ${response.status}${body ? `: ${body}` : ''}`);
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new VoiceModelError(502, 'Ollama tags returned invalid JSON');
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.models)) return [];
    return parsed.models.filter(isRecord).flatMap(item => {
      if (typeof item.name !== 'string' || !item.name) return [];
      return [{
        name: item.name,
        ...(typeof item.size === 'number' && Number.isFinite(item.size) ? { size: item.size } : {}),
        ...(typeof item.modified_at === 'string' ? { modifiedAt: item.modified_at } : {}),
      }];
    });
  };

  const catalog = (): IVoiceModelsCatalog => {
    const state = readState();
    const merged = new Map<string, IVoiceModelCatalogEntry>();
    for (const entry of VOICE_MODEL_CATALOG) merged.set(entry.id, entry);
    const remote = state.catalogCache?.entries ?? [];
    for (const entry of remote) merged.set(entry.id, entry);
    const hasRemote = remote.length > 0;
    return {
      entries: [...merged.values()],
      updatedAt: hasRemote && state.catalogCache ? state.catalogCache.updatedAt : BUILTIN_CATALOG_UPDATED_AT,
      source: hasRemote ? 'merged' : 'builtin',
    };
  };

  const refreshCatalog = async (): Promise<IVoiceModelsCatalog> => {
    const url = (catalogUrl ?? process.env.VUESP_VOICE_MODEL_CATALOG_URL ?? '').trim();
    if (!url) return catalog();
    if (!isHttpUrl(url)) throw new VoiceModelError(502, 'Invalid catalog URL');
    let response: Response;
    try {
      response = await fetch(url, { signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS) });
    } catch (error) {
      throw new VoiceModelError(502, `Catalog fetch failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      const body = await readResponseText(response);
      throw new VoiceModelError(502, `Catalog fetch failed: HTTP ${response.status}${body ? `: ${body}` : ''}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new VoiceModelError(502, 'Catalog returned invalid JSON');
    }
    const entries = validateCatalogPayload(payload);
    const state = readState();
    state.catalogCache = { entries, updatedAt: new Date().toISOString(), source: 'remote' };
    saveState();
    return catalog();
  };

  const isExecutableFile = (filePath: string): boolean => {
    try {
      const info = statSync(filePath);
      if (!info.isFile()) return false;
      if (process.platform === 'win32') return true;
      return (info.mode & 0o111) !== 0;
    } catch {
      return false;
    }
  };

  const resolveInstalledFromDir = (
    entry: IVoiceModelCatalogEntry | undefined,
    dirName: string,
    dirPath: string,
    detected: { kind: TVoiceModelKind; engine: TVoiceModelEngine },
  ): IVoiceModelInstalled => {
    const meta = findCustomMeta(dirName, dirPath);
    const kind = meta?.kind ?? entry?.kind ?? detected.kind;
    const engine = meta?.engine ?? entry?.engine ?? detected.engine;
    const id = entry?.id ?? meta?.id ?? dirName;
    const name = entry?.name ?? meta?.name ?? dirName;
    const modelId = meta?.modelId ?? entry?.modelId ?? dirName;
    let installedAt = meta?.installedAt;
    if (!installedAt) {
      try {
        installedAt = statSync(dirPath).mtime.toISOString();
      } catch {
        // Ignore.
      }
    }
    const relativeGguf = listFilesRecursive(dirPath).find(file => file.toLowerCase().endsWith('.gguf'));
    const ggufPath = meta?.path ?? (relativeGguf ? path.join(dirPath, relativeGguf) : undefined);
    return {
      id,
      kind,
      engine,
      name,
      modelId,
      dir: dirPath,
      ...(ggufPath ? { path: ggufPath } : {}),
      sizeBytes: directorySize(dirPath),
      base: Boolean(entry?.base || meta?.base),
      managed: Boolean(entry) || Boolean(meta),
      ...(entry?.license.name || meta?.licenseName ? { licenseName: entry?.license.name ?? meta?.licenseName } : {}),
      ...(installedAt ? { installedAt } : {}),
      ...(entry?.voices || meta?.voices ? { voices: entry?.voices ?? meta?.voices } : {}),
      ...(meta?.ollamaName ? { ollamaName: meta.ollamaName } : {}),
    };
  };

  const listInstalled = async (): Promise<IVoiceModelInstalled[]> => {
    const entries = catalog().entries;
    const findCatalog = (dirName: string): IVoiceModelCatalogEntry | undefined =>
      entries.find(entry =>
        entry.id === dirName
        || entry.modelId === dirName
        || (entry.source.type === 'archive' && entry.source.installDir === dirName)
        || (entry.source.type === 'files' && entry.source.installDir === dirName)
        || (entry.source.type === 'gigaedge' && entry.source.installDir === dirName));

    const installed = new Map<string, IVoiceModelInstalled>();
    const scanDir = (dirPath: string): void => {
      const dirName = path.basename(dirPath);
      const detected = detectModelFiles(listFilesRecursive(dirPath));
      if (!detected) return;
      const entry = findCatalog(dirName);
      const resolved = resolveInstalledFromDir(entry, dirName, dirPath, detected);
      installed.set(resolved.id, resolved);
    };

    if (existsSync(resolvedModelsDir)) {
      let children: string[] = [];
      try {
        children = readdirSync(resolvedModelsDir).sort();
      } catch {
        children = [];
      }
      for (const child of children) {
        if (child.startsWith('.')) continue;
        const childPath = path.join(resolvedModelsDir, child);
        try {
          if (!statSync(childPath).isDirectory()) continue;
        } catch {
          continue;
        }
        if (child === 'llm') {
          let llmChildren: string[] = [];
          try {
            llmChildren = readdirSync(childPath).sort();
          } catch {
            llmChildren = [];
          }
          for (const llmChild of llmChildren) {
            if (llmChild.startsWith('.')) continue;
            const llmPath = path.join(childPath, llmChild);
            try {
              if (statSync(llmPath).isDirectory()) scanDir(llmPath);
            } catch {
              // Ignore.
            }
          }
          continue;
        }
        scanDir(childPath);
      }
    }

    const gigaEntry = entries.find(entry => entry.engine === 'gigaedge');
    const gigaModelDir = path.join(
      resolvedKeshaCache,
      'models',
      gigaEntry?.source.type === 'gigaedge' ? gigaEntry.source.installDir : 'gigaedge-ru',
    );
    if (isGigaEdgeSupported() && isExecutableFile(resolvedKeshaEngine) && existsSync(gigaModelDir)) {
      let hasFiles = false;
      try {
        hasFiles = readdirSync(gigaModelDir).length > 0;
      } catch {
        hasFiles = false;
      }
      if (hasFiles) {
        const id = gigaEntry?.id ?? 'tts-gigaedge';
        if (!installed.has(id)) {
          const meta = findCustomMeta(path.basename(gigaModelDir), gigaModelDir);
          let installedAt = meta?.installedAt;
          if (!installedAt) {
            try {
              installedAt = statSync(gigaModelDir).mtime.toISOString();
            } catch {
              // Ignore.
            }
          }
          installed.set(id, {
            id,
            kind: 'tts',
            engine: 'gigaedge',
            name: gigaEntry?.name ?? 'GigaEdge TTS',
            modelId: gigaEntry?.modelId ?? 'gigaedge-ru',
            dir: gigaModelDir,
            path: resolvedKeshaEngine,
            sizeBytes: directorySize(gigaModelDir),
            base: Boolean(gigaEntry?.base),
            managed: true,
            ...(gigaEntry?.license.name ? { licenseName: gigaEntry.license.name } : {}),
            ...(installedAt ? { installedAt } : {}),
            ...(gigaEntry?.voices ? { voices: gigaEntry.voices } : {}),
          });
        }
      }
    }

    try {
      const ollamaModels = await fetchOllamaTags();
      for (const model of ollamaModels) {
        const entry = entries.find(item => item.source.type === 'ollama' && item.source.model === model.name);
        const id = entry?.id ?? `ollama-${slug(model.name) || 'model'}`;
        installed.set(id, {
          id,
          kind: 'llm',
          engine: 'ollama',
          name: entry?.name ?? model.name,
          modelId: model.name,
          sizeBytes: model.size ?? 0,
          base: Boolean(entry?.base),
          managed: Boolean(entry),
          ...(entry?.license.name ? { licenseName: entry.license.name } : {}),
          ...(model.modifiedAt ? { installedAt: model.modifiedAt } : {}),
          ollamaName: model.name,
        });
      }
    } catch {
      // Ollama is optional; skip when unavailable.
    }

    return [...installed.values()].sort((left, right) =>
      left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id));
  };

  const parseGpus = async (): Promise<Array<{ name: string; memoryMb?: number }>> => {
    const nvidia = await runCommand(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader'],
      { timeoutMs: 2_000 },
    );
    if (nvidia.code === 0 && nvidia.stdout.trim()) {
      const gpus = nvidia.stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(Boolean)
        .flatMap(line => {
          const [namePart, memoryPart] = line.split(',').map(part => part.trim());
          if (!namePart) return [];
          const memoryMatch = memoryPart?.match(/\d+(?:\.\d+)?/);
          const memory = memoryMatch ? Math.round(Number(memoryMatch[0])) : undefined;
          return [{
            name: namePart,
            ...(memory !== undefined && Number.isFinite(memory) ? { memoryMb: memory } : {}),
          }];
        });
      if (gpus.length) return gpus;
    }
    const lspci = await runCommand('lspci', [], { timeoutMs: 2_000 });
    if (lspci.code === 0 && lspci.stdout.trim()) {
      return lspci.stdout
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => /\b(VGA|3D|Display)\b/i.test(line))
        .map(line => {
          const index = line.indexOf(':');
          const name = index >= 0 ? line.slice(index + 1).trim() : line;
          return { name: name || line };
        });
    }
    return [];
  };

  const systemInfo = async (): Promise<IVoiceSystemInfo> => {
    const cpus = os.cpus();
    let diskTotalBytes: number | undefined;
    let diskFreeBytes: number | undefined;
    try {
      const target = existsSync(resolvedModelsDir) ? resolvedModelsDir : resolvedStateDir;
      const info = statfsSync(target);
      diskTotalBytes = Number(info.blocks) * Number(info.bsize);
      diskFreeBytes = Number(info.bavail) * Number(info.bsize);
    } catch {
      // Disk info is optional.
    }
    const ollamaUrlNow = resolveOllamaUrl();
    let ollamaResult: { url: string; ok: boolean; error?: string };
    try {
      const response = await fetch(`${ollamaUrlNow}/api/tags`, {
        signal: AbortSignal.timeout(OLLAMA_SHORT_TIMEOUT_MS),
      });
      ollamaResult = response.ok
        ? { url: ollamaUrlNow, ok: true }
        : { url: ollamaUrlNow, ok: false, error: `HTTP ${response.status}` };
    } catch (error) {
      ollamaResult = {
        url: ollamaUrlNow,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const gpus = await parseGpus();
    return {
      cpu: cpus[0]?.model?.trim() || 'unknown',
      cores: cpus.length,
      memoryTotalBytes: os.totalmem(),
      memoryFreeBytes: os.freemem(),
      ...(diskTotalBytes !== undefined ? { diskTotalBytes } : {}),
      ...(diskFreeBytes !== undefined ? { diskFreeBytes } : {}),
      gpus,
      ollama: ollamaResult,
      modelsDir: resolvedModelsDir,
    };
  };

  const workspaceRoot = (label: string): string => {
    mkdirSync(resolvedModelsDir, { recursive: true, mode: 0o700 });
    const dir = path.join(resolvedModelsDir, `.tmp-${label}-${randomUUID()}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  };

  const cleanupWorkspace = (dir: string | undefined): void => {
    if (!dir) return;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures.
    }
  };

  const downloadToFile = async (
    url: string,
    destPath: string,
    options: {
      headers?: Record<string, string>;
      expectedSha256?: string;
      onProgress?: (received: number, total: number) => void;
    } = {},
  ): Promise<{ bytes: number; sha256: string }> => {
    let response: Response;
    try {
      response = await fetch(url, { headers: options.headers ?? {} });
    } catch (error) {
      throw new VoiceModelError(502, `Download failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      const body = await readResponseText(response);
      throw new VoiceModelError(502, `Download failed: HTTP ${response.status}${body ? `: ${body}` : ''}`);
    }
    const total = Number(response.headers.get('content-length')) || 0;
    await mkdir(path.dirname(destPath), { recursive: true, mode: 0o700 });
    const partPath = `${destPath}.part`;
    const output = createWriteStream(partPath, { mode: 0o600 });
    const finished = new Promise<void>((resolve, reject) => {
      output.once('error', reject);
      output.once('finish', resolve);
    });
    finished.catch(() => undefined);
    const hash = createHash('sha256');
    let received = 0;
    try {
      const reader = response.body?.getReader();
      if (!reader) {
        const buffer = Buffer.from(await response.arrayBuffer());
        received = buffer.length;
        hash.update(buffer);
        output.write(buffer);
        options.onProgress?.(received, total || received);
      } else {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = Buffer.from(value);
          received += chunk.length;
          hash.update(chunk);
          if (!output.write(chunk)) await once(output, 'drain');
          options.onProgress?.(received, total);
        }
      }
      output.end();
      await finished;
    } catch (error) {
      output.destroy();
      rmSync(partPath, { force: true });
      throw new VoiceModelError(502, `Download failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const sha256 = hash.digest('hex');
    if (options.expectedSha256 && sha256.toLowerCase() !== options.expectedSha256.toLowerCase()) {
      rmSync(partPath, { force: true });
      throw new VoiceModelError(400, 'SHA-256 mismatch for downloaded file', 'SHA256_MISMATCH');
    }
    await rename(partPath, destPath);
    return { bytes: received, sha256 };
  };

  const extractArchive = async (archivePath: string, destDir: string): Promise<void> => {
    await mkdir(destDir, { recursive: true, mode: 0o700 });
    if (archivePath.toLowerCase().endsWith('.zip')) {
      const list = await runCommand('unzip', ['-Z1', archivePath], { timeoutMs: COMMAND_TIMEOUT_MS });
      if (list.code !== 0) throw new VoiceModelError(400, 'Invalid zip archive');
      if (list.stdout.split(/\r?\n/).filter(Boolean).some(name => !safeArchiveEntry(name))) {
        throw new VoiceModelError(400, 'Unsafe path in archive', 'UNSAFE_ARCHIVE_PATH');
      }
      const unzip = await runCommand('unzip', ['-q', archivePath, '-d', destDir], { timeoutMs: COMMAND_TIMEOUT_MS });
      if (unzip.code !== 0) throw new VoiceModelError(400, `Archive extraction failed: ${unzip.stderr.trim()}`);
    } else {
      const list = await runCommand('tar', ['-tf', archivePath], { timeoutMs: COMMAND_TIMEOUT_MS });
      if (list.code !== 0) throw new VoiceModelError(400, 'Invalid tar archive');
      if (list.stdout.split(/\r?\n/).filter(Boolean).some(name => !safeArchiveEntry(name))) {
        throw new VoiceModelError(400, 'Unsafe path in archive', 'UNSAFE_ARCHIVE_PATH');
      }
      const verbose = await runCommand('tar', ['-tvf', archivePath], { timeoutMs: COMMAND_TIMEOUT_MS });
      if (verbose.code === 0 && verbose.stdout.split(/\r?\n/).some(line => /^[lh]/.test(line))) {
        throw new VoiceModelError(400, 'Archive contains a symbolic link', 'UNSAFE_ARCHIVE_PATH');
      }
      const extract = await runCommand('tar', ['-xf', archivePath, '-C', destDir], { timeoutMs: COMMAND_TIMEOUT_MS });
      if (extract.code !== 0) throw new VoiceModelError(400, `Archive extraction failed: ${extract.stderr.trim()}`);
    }
    assertNoSymlinks(destDir);
  };

  const resolveArchiveRoot = (extractDir: string, stripRoot?: boolean): string => {
    if (stripRoot === false) return extractDir;
    try {
      const entries = readdirSync(extractDir, { withFileTypes: true })
        .filter(entry => entry.name !== '.gitattributes' && entry.name !== '.DS_Store');
      if (entries.length === 1 && entries[0]?.isDirectory()) return path.join(extractDir, entries[0].name);
    } catch {
      // Fall through.
    }
    return extractDir;
  };

  const moveIntoPlace = (root: string, target: string, operation: IVoiceModelOperation): void => {
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const backup = `${target}.backup-${operation.id}`;
    let hadExisting = false;
    try {
      if (existsSync(target)) {
        renameSync(target, backup);
        hadExisting = true;
      }
      renameSync(root, target);
    } catch (error) {
      if (hadExisting && existsSync(backup) && !existsSync(target)) {
        try {
          renameSync(backup, target);
        } catch {
          // Ignore restore failure.
        }
      }
      throw new VoiceModelError(500, `Failed to install model files: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (hadExisting) {
      try {
        rmSync(backup, { recursive: true, force: true });
      } catch {
        // Best effort cleanup.
      }
    }
  };

  const targetForDir = (installDir: string): string => {
    if (!isSafeDirName(installDir)) throw new VoiceModelError(400, 'Invalid install directory');
    return path.join(resolvedModelsDir, installDir);
  };

  const assertModelMatches = (root: string, kind: TVoiceModelKind, engine: TVoiceModelEngine): void => {
    if (!validateModelDirectory(root, kind, engine)) {
      throw new VoiceModelError(400, `Model files do not match ${kind}/${engine}`, 'INVALID_MODEL_FILES');
    }
  };

  const installArchiveFromFile = async (
    archivePath: string,
    operation: IVoiceModelOperation,
    options: {
      id: string;
      name: string;
      kind: TVoiceModelKind;
      engine: TVoiceModelEngine;
      installDir?: string;
      licenseName?: string;
      base?: boolean;
      stripRoot?: boolean;
      workspace: string;
    },
  ): Promise<{ installedId: string; dir: string }> => {
    const extractDir = path.join(options.workspace, 'extract');
    await extractArchive(archivePath, extractDir);
    updateOperation(operation, { phase: 'extracting', message: 'Archive extracted' });
    const root = resolveArchiveRoot(extractDir, options.stripRoot);
    assertModelMatches(root, options.kind, options.engine);
    const installDir = options.installDir ?? options.id;
    const target = targetForDir(installDir);
    if (existsSync(target)) throw new VoiceModelError(409, 'Model is already installed', 'ALREADY_INSTALLED');
    moveIntoPlace(root, target, operation);
    setCustomMeta({
      id: options.id,
      kind: options.kind,
      engine: options.engine,
      name: options.name,
      modelId: installDir,
      dir: target,
      installedAt: new Date().toISOString(),
      ...(options.licenseName ? { licenseName: options.licenseName } : {}),
      ...(options.base ? { base: true } : {}),
    });
    updateOperation(operation, { phase: 'done', message: 'Installed' });
    return { installedId: options.id, dir: target };
  };

  const installGgufFile = async (
    sourcePath: string,
    operation: IVoiceModelOperation,
    options: {
      id: string;
      name: string;
      engine: TVoiceModelEngine;
      licenseName?: string;
      base?: boolean;
      sourceIsTemp: boolean;
      workspace: string;
    },
  ): Promise<{ installedId: string; path: string; ollamaName?: string }> => {
    if (options.engine !== 'ollama' && options.engine !== 'llama.cpp') {
      throw new VoiceModelError(400, 'GGUF upload is supported only for ollama or llama.cpp engines');
    }
    if (!isSafeDirName(options.id)) throw new VoiceModelError(400, 'Invalid model id');
    const targetDir = path.join(resolvedModelsDir, 'llm', options.id);
    if (existsSync(targetDir)) throw new VoiceModelError(409, 'Model is already installed', 'ALREADY_INSTALLED');
    await mkdir(targetDir, { recursive: true, mode: 0o700 });
    const targetFile = path.join(targetDir, 'model.gguf');
    updateOperation(operation, { phase: 'saving', message: 'Saving GGUF model' });
    if (options.sourceIsTemp) await rename(sourcePath, targetFile);
    else await copyFile(sourcePath, targetFile);
    const stats = await stat(targetFile);
    if (!stats.isFile() || stats.size <= 0) throw new VoiceModelError(400, 'GGUF model file is empty');
    const installedAt = new Date().toISOString();
    if (options.engine === 'ollama') {
      const ollamaName = slug(options.name || options.id) || `vuesp-${slug(options.id) || 'model'}`;
      const modelfile = path.join(options.workspace, `Modelfile-${operation.id}`);
      await writeFile(modelfile, `FROM ${targetFile}\n`, { encoding: 'utf8', mode: 0o600 });
      updateOperation(operation, { phase: 'ollama-create', message: `Creating Ollama model ${ollamaName}` });
      const result = await runCommand('ollama', ['create', ollamaName, '-f', modelfile], {
        timeoutMs: COMMAND_TIMEOUT_MS,
      });
      try {
        rmSync(modelfile, { force: true });
      } catch {
        // Ignore.
      }
      if (result.code !== 0) {
        const detail = (result.stderr || result.stdout || `exit code ${result.code}`).trim();
        throw new VoiceModelError(502, `Ollama create failed: ${detail}. GGUF saved at ${targetFile}`, 'OLLAMA_CREATE_FAILED');
      }
      setCustomMeta({
        id: options.id,
        kind: 'llm',
        engine: 'ollama',
        name: options.name,
        modelId: ollamaName,
        dir: targetDir,
        path: targetFile,
        installedAt,
        ollamaName,
        ...(options.licenseName ? { licenseName: options.licenseName } : {}),
        ...(options.base ? { base: true } : {}),
      });
      updateOperation(operation, { phase: 'done', message: 'Installed' });
      return { installedId: options.id, path: targetFile, ollamaName };
    }
    setCustomMeta({
      id: options.id,
      kind: 'llm',
      engine: 'llama.cpp',
      name: options.name,
      modelId: options.id,
      dir: targetDir,
      path: targetFile,
      installedAt,
      ...(options.licenseName ? { licenseName: options.licenseName } : {}),
      ...(options.base ? { base: true } : {}),
    });
    const hint = 'Подключите файл в llama.cpp и укажите сервер как OpenAI-compatible в настройках LLM.';
    updateOperation(operation, { phase: 'done', message: hint });
    return { installedId: options.id, path: targetFile };
  };

  const installGigaEdge = async (
    entry: IVoiceModelCatalogEntry,
    operation: IVoiceModelOperation,
    workspace: string,
  ): Promise<{ installedId: string; enginePath: string; modelDir: string }> => {
    assertGigaEdgePlatform('gigaedge');
    if (entry.source.type !== 'gigaedge') throw new VoiceModelError(400, 'Invalid GigaEdge source');
    const source = entry.source;
    const modelDir = path.join(resolvedKeshaCache, 'models', source.installDir);
    mkdirSync(path.dirname(resolvedKeshaEngine), { recursive: true, mode: 0o700 });
    let engineNeedsDownload = !existsSync(resolvedKeshaEngine);
    if (!engineNeedsDownload) {
      try {
        const head = await fetch(source.engineUrl, { method: 'HEAD' });
        const expected = Number(head.headers.get('content-length')) || 0;
        if (expected > 0 && statSync(resolvedKeshaEngine).size !== expected) engineNeedsDownload = true;
      } catch {
        // Keep existing engine when HEAD fails.
      }
    }
    if (engineNeedsDownload) {
      updateOperation(operation, { phase: 'engine', message: 'Downloading kesha-engine' });
      const tempEngine = path.join(workspace, 'kesha-engine');
      await downloadToFile(source.engineUrl, tempEngine, {
        onProgress: (received, total) => updateOperation(operation, {
          phase: 'engine',
          receivedBytes: received,
          ...(total > 0 ? { totalBytes: total } : {}),
        }),
      });
      await chmod(tempEngine, 0o755);
      renameSync(tempEngine, resolvedKeshaEngine);
    }
    updateOperation(operation, { phase: 'catalog', message: 'Listing GigaEdge model files' });
    const apiUrl = `https://huggingface.co/api/models/${source.modelRepo}/revision/${source.modelRevision}?blobs=true`;
    let response: Response;
    try {
      response = await fetch(apiUrl, { signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      throw new VoiceModelError(502, `GigaEdge model list failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      const body = await readResponseText(response);
      throw new VoiceModelError(502, `GigaEdge model list failed: HTTP ${response.status}${body ? `: ${body}` : ''}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new VoiceModelError(502, 'GigaEdge model list returned invalid JSON');
    }
    if (!isRecord(payload) || !Array.isArray(payload.siblings)) {
      throw new VoiceModelError(502, 'GigaEdge model list is invalid');
    }
    const files = payload.siblings.flatMap(item => {
      if (!isRecord(item) || typeof item.rfilename !== 'string' || !isSafeRelativePath(item.rfilename)) return [];
      const lfs = isRecord(item.lfs) ? item.lfs : {};
      const size = typeof item.size === 'number' ? item.size : typeof lfs.size === 'number' ? lfs.size : 0;
      return [{ path: item.rfilename, size }];
    });
    if (!files.length) throw new VoiceModelError(502, 'GigaEdge model list is empty');
    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    updateOperation(operation, { phase: 'downloading', receivedBytes: 0, totalBytes });
    let completedBytes = 0;
    const active = new Map<string, number>();
    const reportProgress = (): void => {
      const activeBytes = [...active.values()].reduce((sum, value) => sum + value, 0);
      updateOperation(operation, { receivedBytes: completedBytes + activeBytes, totalBytes });
    };
    const queue = [...files];
    const worker = async (): Promise<void> => {
      while (queue.length) {
        const file = queue.shift();
        if (!file) break;
        const parent = path.resolve(modelDir);
        const resolvedTarget = path.resolve(modelDir, file.path);
        if (!resolvedTarget.startsWith(`${parent}${path.sep}`)) {
          throw new VoiceModelError(400, 'Unsafe GigaEdge model path');
        }
        if (existsSync(resolvedTarget) && file.size > 0 && statSync(resolvedTarget).size === file.size) {
          completedBytes += file.size;
          reportProgress();
          continue;
        }
        const encoded = file.path.split('/').map(segment => encodeURIComponent(segment)).join('/');
        const url = `https://huggingface.co/${source.modelRepo}/resolve/${source.modelRevision}/${encoded}`;
        const result = await downloadToFile(url, resolvedTarget, {
          onProgress: received => {
            active.set(file.path, received);
            reportProgress();
          },
        });
        active.delete(file.path);
        completedBytes += result.bytes;
        reportProgress();
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(4, files.length) }, () => worker()));
    } catch (error) {
      if (error instanceof VoiceModelError) throw error;
      throw new VoiceModelError(502, `GigaEdge model download failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (
      !existsSync(path.join(modelDir, 'config.yaml'))
      || !existsSync(path.join(modelDir, 'models'))
      || !existsSync(path.join(modelDir, 'text'))
    ) {
      throw new VoiceModelError(400, 'GigaEdge model files are incomplete', 'INVALID_MODEL_FILES');
    }
    setCustomMeta({
      id: entry.id,
      kind: entry.kind,
      engine: entry.engine,
      name: entry.name,
      modelId: entry.modelId ?? 'gigaedge-ru',
      dir: modelDir,
      path: resolvedKeshaEngine,
      installedAt: new Date().toISOString(),
      licenseName: entry.license.name,
      ...(entry.voices ? { voices: entry.voices } : {}),
    });
    updateOperation(operation, { phase: 'done', message: 'Installed' });
    return { installedId: entry.id, enginePath: resolvedKeshaEngine, modelDir };
  };

  const pullOllamaModel = async (model: string, operation: IVoiceModelOperation): Promise<void> => {
    const response = await ollamaFetch('/api/pull', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: model, stream: true }),
    }, 30 * 60_000);
    if (!response.ok) {
      const body = await readResponseText(response);
      throw new VoiceModelError(502, `Ollama pull failed: HTTP ${response.status}${body ? `: ${body}` : ''}`);
    }
    if (!response.body) {
      updateOperation(operation, { phase: 'done', message: 'Pulled' });
      return;
    }
    let streamError: string | undefined;
    await parseNdjson(response.body, record => {
      if (typeof record.error === 'string') {
        streamError = record.error;
        return;
      }
      const status = typeof record.status === 'string' ? record.status : undefined;
      const completed = typeof record.completed === 'number' ? record.completed : undefined;
      const total = typeof record.total === 'number' ? record.total : undefined;
      updateOperation(operation, {
        ...(status ? { phase: status, message: status } : {}),
        ...(completed !== undefined ? { receivedBytes: completed } : {}),
        ...(total !== undefined && total > 0 ? { totalBytes: total } : {}),
      });
    });
    if (streamError) throw new VoiceModelError(502, `Ollama pull failed: ${streamError}`);
    updateOperation(operation, { phase: 'done', message: 'Pulled' });
  };

  const ollamaPull = async (modelInput: string): Promise<IVoiceModelOperation> => {
    const model = validateOllamaModelName(modelInput);
    return startBackgroundOperation('ollama-pull', model, op => pullOllamaModel(model, op));
  };

  const deleteOllamaModel = async (nameInput: string): Promise<void> => {
    const name = validateOllamaModelName(nameInput);
    const response = await ollamaFetch('/api/delete', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    }, 10_000);
    if (!response.ok) {
      const body = await readResponseText(response);
      throw new VoiceModelError(502, `Ollama delete failed: HTTP ${response.status}${body ? `: ${body}` : ''}`);
    }
    const state = readState();
    let changed = false;
    for (const [key, meta] of Object.entries(state.customModels)) {
      if (meta.ollamaName === name) {
        delete state.customModels[key];
        changed = true;
      }
    }
    if (changed) saveState();
  };

  const requireCatalogEntry = (id: string): IVoiceModelCatalogEntry => {
    const entry = catalog().entries.find(item => item.id === id);
    if (!entry) throw new VoiceModelError(404, `Model not found in catalog: ${id}`, 'NOT_FOUND');
    return entry;
  };

  const installCatalogEntry = async (
    id: string,
    options: IInstallCatalogOptions = {},
  ): Promise<IVoiceModelOperation> => {
    const entry = requireCatalogEntry(id);
    assertGigaEdgePlatform(entry.engine);
    if (entry.source.type === 'external') {
      throw new VoiceModelError(
        400,
        'External/BYOL models cannot be installed automatically; use upload or import',
        'EXTERNAL_NOT_INSTALLABLE',
      );
    }
    const installed = await listInstalled();
    if (installed.some(item => item.id === entry.id)) {
      throw new VoiceModelError(409, 'Model is already installed', 'ALREADY_INSTALLED');
    }
    if (entry.license.requiresAcceptance) {
      const state = readState();
      if (!state.acceptedLicenses[entry.id] && options.acceptLicense !== true) {
        throw new VoiceModelError(409, 'License acceptance is required', 'LICENSE_ACCEPTANCE_REQUIRED', {
          license: entry.license,
          id: entry.id,
        });
      }
    }
    recordAcceptedLicense(entry);
    return startBackgroundOperation('install', entry.id, async operation => {
      const workspace = workspaceRoot(`install-${entry.id}`);
      try {
        if (entry.source.type === 'archive') {
          updateOperation(operation, { phase: 'downloading', message: 'Downloading archive' });
          const archivePath = path.join(workspace, 'archive');
          await downloadToFile(entry.source.url, archivePath, {
            ...(entry.source.sha256 ? { expectedSha256: entry.source.sha256 } : {}),
            onProgress: (received, total) => updateOperation(operation, {
              phase: 'downloading',
              receivedBytes: received,
              ...(total > 0 ? { totalBytes: total } : {}),
            }),
          });
          return await installArchiveFromFile(archivePath, operation, {
            id: entry.id,
            name: entry.name,
            kind: entry.kind,
            engine: entry.engine,
            installDir: entry.source.installDir,
            licenseName: entry.license.name,
            base: Boolean(entry.base),
            ...(entry.source.stripRoot !== undefined ? { stripRoot: entry.source.stripRoot } : {}),
            workspace,
          });
        }
        if (entry.source.type === 'files') {
          const tempRoot = path.join(workspace, 'files');
          let total = 0;
          let declaredTotal = 0;
          for (const file of entry.source.files) {
            if (!isSafeRelativePath(file.path)) throw new VoiceModelError(400, 'Unsafe file path');
            const dest = path.join(tempRoot, file.path);
            if (!path.resolve(dest).startsWith(`${path.resolve(tempRoot)}${path.sep}`)) {
              throw new VoiceModelError(400, 'Unsafe file path');
            }
            const downloaded = await downloadToFile(file.url, dest, {
              ...(file.sha256 ? { expectedSha256: file.sha256 } : {}),
              onProgress: received => updateOperation(operation, {
                phase: `downloading ${file.path}`,
                receivedBytes: total + received,
                ...(declaredTotal > 0 ? { totalBytes: declaredTotal } : {}),
              }),
            });
            total += downloaded.bytes;
            declaredTotal = Math.max(declaredTotal, total);
            updateOperation(operation, { receivedBytes: total });
          }
          updateOperation(operation, { phase: 'validating' });
          assertModelMatches(tempRoot, entry.kind, entry.engine);
          const target = targetForDir(entry.source.installDir);
          if (existsSync(target)) throw new VoiceModelError(409, 'Model is already installed', 'ALREADY_INSTALLED');
          moveIntoPlace(tempRoot, target, operation);
          setCustomMeta({
            id: entry.id,
            kind: entry.kind,
            engine: entry.engine,
            name: entry.name,
            modelId: entry.modelId ?? entry.source.installDir,
            dir: target,
            installedAt: new Date().toISOString(),
            licenseName: entry.license.name,
            ...(entry.base ? { base: true } : {}),
            ...(entry.voices ? { voices: entry.voices } : {}),
          });
          updateOperation(operation, { phase: 'done', message: 'Installed' });
          return { installedId: entry.id, dir: target };
        }
        if (entry.source.type === 'gigaedge') {
          return await installGigaEdge(entry, operation, workspace);
        }
        if (entry.source.type === 'ollama') {
          updateOperation(operation, { phase: 'pulling', message: `Pulling ${entry.source.model}` });
          await pullOllamaModel(entry.source.model, operation);
          return { installedId: entry.id, model: entry.source.model };
        }
        throw new VoiceModelError(400, 'Unsupported source type');
      } finally {
        cleanupWorkspace(workspace);
      }
    });
  };

  const installFromUrl = async (input: IInstallFromUrlInput): Promise<IVoiceModelOperation> => {
    if (!isRecord(input) || typeof input.url !== 'string' || !isHttpUrl(input.url)) {
      throw new VoiceModelError(400, 'url must be an http(s) URL');
    }
    const kinds: TVoiceModelKind[] = ['asr', 'tts', 'llm'];
    const engines: TVoiceModelEngine[] = ['sherpa', 'whisper', 'piper', 'gigaedge', 'ollama', 'llama.cpp', 'openai-compatible'];
    if (!kinds.includes(input.kind)) throw new VoiceModelError(400, 'Invalid model kind');
    if (!engines.includes(input.engine) || !isKindEngineAllowed(input.kind, input.engine)) {
      throw new VoiceModelError(400, 'Invalid model engine for this kind');
    }
    assertGigaEdgePlatform(input.engine);
    const token = typeof input.token === 'string' && input.token.trim() ? input.token.trim() : undefined;
    let filename = 'download';
    try {
      filename = path.posix.basename(new URL(input.url).pathname) || 'download';
    } catch {
      // Keep fallback.
    }
    const baseId = input.id?.trim() || filename.replace(/\.(tar\.gz|tgz|tar\.bz2|tbz2|tar|zip|gguf)$/i, '');
    const id = baseId || `custom-${Date.now()}`;
    if (!isSafeDirName(id)) throw new VoiceModelError(400, 'Invalid model id');
    const name = input.name?.trim() || filename;
    return startBackgroundOperation('install', id, async operation => {
      const workspace = workspaceRoot(`url-${id}`);
      try {
        const downloadedPath = path.join(workspace, filename);
        updateOperation(operation, { phase: 'downloading', message: 'Downloading model' });
        await downloadToFile(input.url, downloadedPath, {
          ...(token ? { headers: { Authorization: `Bearer ${token}` } } : {}),
          onProgress: (received, total) => updateOperation(operation, {
            phase: 'downloading',
            receivedBytes: received,
            ...(total > 0 ? { totalBytes: total } : {}),
          }),
        });
        if (filename.toLowerCase().endsWith('.gguf')) {
          return await installGgufFile(downloadedPath, operation, {
            id,
            name,
            engine: input.engine,
            sourceIsTemp: true,
            workspace,
          });
        }
        return await installArchiveFromFile(downloadedPath, operation, {
          id,
          name,
          kind: input.kind,
          engine: input.engine,
          workspace,
        });
      } finally {
        cleanupWorkspace(workspace);
      }
    });
  };

  const isArchiveFilename = (filename: string): boolean =>
    /\.(tar\.gz|tgz|tar\.bz2|tbz2|tar|zip)$/i.test(filename);

  const uploadModel = async (
    stream: NodeJS.ReadableStream,
    meta: IUploadModelMeta,
  ): Promise<IUploadModelResult> => {
    if (!isRecord(meta)) throw new VoiceModelError(400, 'Upload metadata is required');
    const kinds: TVoiceModelKind[] = ['asr', 'tts', 'llm'];
    const engines: TVoiceModelEngine[] = ['sherpa', 'whisper', 'piper', 'gigaedge', 'ollama', 'llama.cpp', 'openai-compatible'];
    if (!kinds.includes(meta.kind)) throw new VoiceModelError(400, 'Invalid model kind');
    if (!engines.includes(meta.engine) || !isKindEngineAllowed(meta.kind, meta.engine)) {
      throw new VoiceModelError(400, 'Invalid model engine for this kind');
    }
    assertGigaEdgePlatform(meta.engine);
    const filenameRaw = typeof meta.filename === 'string' ? path.basename(meta.filename.trim()) : '';
    if (!filenameRaw) throw new VoiceModelError(400, 'filename is required for upload');
    const baseId = meta.id?.trim() || filenameRaw.replace(/\.(tar\.gz|tgz|tar\.bz2|tbz2|tar|zip|gguf)$/i, '');
    const id = baseId || `custom-${Date.now()}`;
    if (!isSafeDirName(id)) throw new VoiceModelError(400, 'Invalid model id');
    const name = meta.name?.trim() || filenameRaw;
    const operation = createOperation('upload', id);
    const workspace = workspaceRoot(`upload-${id}`);
    const tempFile = path.join(workspace, filenameRaw);
    try {
      const output = createWriteStream(tempFile, { mode: 0o600 });
      const finished = new Promise<void>((resolve, reject) => {
        output.once('error', reject);
        output.once('finish', resolve);
      });
      finished.catch(() => undefined);
      let received = 0;
      updateOperation(operation, {
        phase: 'uploading',
        ...(meta.totalBytes && meta.totalBytes > 0 ? { totalBytes: meta.totalBytes } : {}),
      });
      try {
        for await (const chunk of stream as AsyncIterable<Buffer | Uint8Array | string>) {
          const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          received += buffer.length;
          if (received > uploadLimit) {
            output.destroy();
            throw new VoiceModelError(413, `Upload exceeds limit of ${uploadLimit} bytes`, 'UPLOAD_TOO_LARGE');
          }
          if (!output.write(buffer)) await once(output, 'drain');
          updateOperation(operation, { receivedBytes: received });
        }
        output.end();
        await finished;
      } catch (error) {
        output.destroy();
        throw error;
      }
      updateOperation(operation, { phase: 'processing' });
      await executeOperation(operation, async () => {
        if (filenameRaw.toLowerCase().endsWith('.gguf')) {
          return await installGgufFile(tempFile, operation, {
            id,
            name,
            engine: meta.engine,
            sourceIsTemp: true,
            workspace,
          });
        }
        if (isArchiveFilename(filenameRaw)) {
          return await installArchiveFromFile(tempFile, operation, {
            id,
            name,
            kind: meta.kind,
            engine: meta.engine,
            workspace,
          });
        }
        throw new VoiceModelError(400, 'Unsupported file type: expected .gguf or a tar/zip archive');
      });
      const installedList = await listInstalled();
      const installed = installedList.find(item => item.id === id);
      if (!installed) throw new VoiceModelError(500, 'Installed model was not found after upload');
      return { operation, installed };
    } catch (error) {
      if (operation.status === 'running') {
        operation.status = 'error';
        operation.error = error instanceof Error ? error.message : String(error);
        operation.finishedAt = Date.now();
      }
      throw error;
    } finally {
      cleanupWorkspace(workspace);
    }
  };

  const copyDirectoryWithProgress = async (
    sourceDir: string,
    destDir: string,
    onProgress: (bytes: number) => void,
    depth = 0,
  ): Promise<void> => {
    if (depth > 20) throw new VoiceModelError(400, 'Directory nesting is too deep');
    await mkdir(destDir, { recursive: true, mode: 0o700 });
    const entries = await readdir(sourceDir, { withFileTypes: true });
    for (const entry of entries) {
      const sourcePath = path.join(sourceDir, entry.name);
      const destPath = path.join(destDir, entry.name);
      if (entry.isSymbolicLink()) throw new VoiceModelError(400, 'Symlinks are not allowed in imported model');
      if (entry.isDirectory()) await copyDirectoryWithProgress(sourcePath, destPath, onProgress, depth + 1);
      else if (entry.isFile()) {
        await copyFile(sourcePath, destPath);
        const info = await stat(destPath);
        onProgress(info.size);
      }
    }
  };

  const importModel = async (input: IImportModelInput): Promise<IVoiceModelOperation> => {
    if (!isRecord(input) || typeof input.path !== 'string' || !input.path.trim()) {
      throw new VoiceModelError(400, 'path is required');
    }
    const kinds: TVoiceModelKind[] = ['asr', 'tts', 'llm'];
    const engines: TVoiceModelEngine[] = ['sherpa', 'whisper', 'piper', 'gigaedge', 'ollama', 'llama.cpp', 'openai-compatible'];
    if (!kinds.includes(input.kind)) throw new VoiceModelError(400, 'Invalid model kind');
    if (!engines.includes(input.engine) || !isKindEngineAllowed(input.kind, input.engine)) {
      throw new VoiceModelError(400, 'Invalid model engine for this kind');
    }
    assertGigaEdgePlatform(input.engine);
    const sourcePath = path.resolve(input.path);
    let info;
    try {
      info = lstatSync(sourcePath);
    } catch {
      throw new VoiceModelError(404, 'Import path not found', 'NOT_FOUND');
    }
    if (info.isSymbolicLink()) throw new VoiceModelError(400, 'Symlinks are not allowed for import');
    const filename = path.basename(sourcePath);
    const baseId = input.id?.trim() || filename.replace(/\.(tar\.gz|tgz|tar\.bz2|tbz2|tar|zip|gguf)$/i, '');
    const id = baseId || `custom-${Date.now()}`;
    if (!isSafeDirName(id)) throw new VoiceModelError(400, 'Invalid model id');
    const name = input.name?.trim() || filename;
    return startBackgroundOperation('import', id, async operation => {
      const workspace = workspaceRoot(`import-${id}`);
      try {
        updateOperation(operation, { phase: 'importing' });
        if (info.isDirectory()) {
          const copied = path.join(workspace, 'imported');
          await copyDirectoryWithProgress(sourcePath, copied, bytes => {
            updateOperation(operation, { receivedBytes: (operation.receivedBytes ?? 0) + bytes });
          });
          assertModelMatches(copied, input.kind, input.engine);
          const target = targetForDir(id);
          if (existsSync(target)) throw new VoiceModelError(409, 'Model is already installed', 'ALREADY_INSTALLED');
          moveIntoPlace(copied, target, operation);
          setCustomMeta({
            id,
            kind: input.kind,
            engine: input.engine,
            name,
            modelId: id,
            dir: target,
            installedAt: new Date().toISOString(),
            ...(input.licenseName ? { licenseName: input.licenseName } : {}),
          });
          return { installedId: id, dir: target };
        }
        if (filename.toLowerCase().endsWith('.gguf')) {
          return await installGgufFile(sourcePath, operation, {
            id,
            name,
            engine: input.engine,
            ...(input.licenseName ? { licenseName: input.licenseName } : {}),
            sourceIsTemp: false,
            workspace,
          });
        }
        if (isArchiveFilename(filename)) {
          return await installArchiveFromFile(sourcePath, operation, {
            id,
            name,
            kind: input.kind,
            engine: input.engine,
            ...(input.licenseName ? { licenseName: input.licenseName } : {}),
            workspace,
          });
        }
        throw new VoiceModelError(400, 'Import supports a directory, .gguf file or tar/zip archive');
      } finally {
        cleanupWorkspace(workspace);
      }
    });
  };

  const deleteInstalled = async (id: string): Promise<void> => {
    const installedList = await listInstalled();
    const installed = installedList.find(item => item.id === id);
    if (!installed) throw new VoiceModelError(404, 'Installed model not found', 'NOT_FOUND');
    const entry = catalog().entries.find(item => item.id === id);
    if (installed.base || entry?.base) {
      throw new VoiceModelError(409, 'Base model cannot be deleted', 'BASE_MODEL_PROTECTED');
    }
    if (installed.ollamaName && installed.engine === 'ollama') {
      await deleteOllamaModel(installed.ollamaName);
      removeCustomMeta(id);
      return;
    }
    if (installed.engine === 'gigaedge') {
      const baseDir = path.join(resolvedKeshaCache, 'models');
      const modelDir = installed.dir ? path.resolve(installed.dir) : path.join(baseDir, installed.modelId || 'gigaedge-ru');
      const root = existsSync(baseDir) ? realpathSync(baseDir) : path.resolve(baseDir);
      let target = modelDir;
      try {
        target = existsSync(modelDir) ? realpathSync(modelDir) : modelDir;
      } catch {
        // Use resolved path.
      }
      if (target === root || !target.startsWith(`${root}${path.sep}`)) {
        throw new VoiceModelError(400, 'Refusing to delete path outside GigaEdge cache');
      }
      if (existsSync(target)) await rm(target, { recursive: true, force: true });
      removeCustomMeta(id);
      return;
    }
    const root = existsSync(resolvedModelsDir) ? realpathSync(resolvedModelsDir) : path.resolve(resolvedModelsDir);
    const candidate = installed.dir
      ?? (installed.path ? path.dirname(installed.path) : path.join(resolvedModelsDir, installed.modelId));
    let target = path.resolve(candidate);
    try {
      if (existsSync(target)) target = realpathSync(target);
    } catch {
      // Keep resolved path.
    }
    if (target === root || !target.startsWith(`${root}${path.sep}`)) {
      throw new VoiceModelError(400, 'Refusing to delete path outside models directory');
    }
    if (!existsSync(target)) throw new VoiceModelError(404, 'Installed model files not found', 'NOT_FOUND');
    await rm(target, { recursive: true, force: true });
    removeCustomMeta(id);
  };

  const getOperation = (id: string): IVoiceModelOperation | undefined => operations.get(id);

  const listOperations = (): IVoiceModelOperation[] =>
    [...operations.values()].sort((left, right) => right.startedAt - left.startedAt);

  return {
    catalog,
    refreshCatalog,
    listInstalled,
    systemInfo,
    installCatalogEntry,
    installFromUrl,
    uploadModel,
    importModel,
    deleteInstalled,
    deleteOllamaModel,
    ollamaPull,
    getOperation,
    listOperations,
  };
};
