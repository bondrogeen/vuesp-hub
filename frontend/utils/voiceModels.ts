import type {
  IVoiceModelCatalogEntry,
  IVoiceModelInstalled,
  IVoiceModelLicense,
  IVoiceModelOperation,
  TVoiceModelEngine,
  TVoiceModelKind,
  TVoiceModelPrice,
} from '@root/shared/voiceModels.ts';
import type {
  IVoiceModelUploadMeta,
  IVoiceModelUploadProgress,
  TVoiceCatalogAction,
  TVoiceModelFilter,
  TVoiceModelSourceMode,
} from '@/types/voiceModels.ts';

const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const;

export const VOICE_MODEL_KINDS: readonly TVoiceModelKind[] = ['asr', 'tts', 'llm'];

export const VOICE_MODEL_ENGINES_BY_KIND: Record<TVoiceModelKind, readonly TVoiceModelEngine[]> = {
  asr: ['sherpa', 'whisper'],
  tts: ['piper', 'gigaedge'],
  llm: ['ollama', 'llama.cpp'],
};

export const VOICE_MODEL_ENGINE_VALUES: readonly TVoiceModelEngine[] = [
  'sherpa',
  'whisper',
  'piper',
  'gigaedge',
  'ollama',
  'llama.cpp',
  'openai-compatible',
];

export const VOICE_MODEL_SOURCE_MODES: readonly TVoiceModelSourceMode[] = ['file', 'url', 'path', 'ollama'];

export const formatBytes = (bytes: number | null | undefined): string => {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '0 B';
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  if (unitIndex === 0) return `${Math.round(value)} ${BYTE_UNITS[0]}`;
  const fixed = value >= 100
    ? value.toFixed(0)
    : value >= 10
      ? value.toFixed(1).replace(/\.0$/, '')
      : value.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
  return `${fixed} ${BYTE_UNITS[unitIndex]}`;
};

export const voiceEngineValuesForKind = (kind: TVoiceModelKind): readonly TVoiceModelEngine[] =>
  VOICE_MODEL_ENGINES_BY_KIND[kind];

const PIPER_VOICE_MODEL_ID_RE = /^vits-piper-ru_RU-(.+)-medium$/;

export const parsePiperVoiceModelId = (modelId: string): string | null => {
  const match = PIPER_VOICE_MODEL_ID_RE.exec(modelId.trim());
  return match?.[1] ?? null;
};

export const findInstalledVoiceModel = (
  installed: readonly IVoiceModelInstalled[],
  kind: TVoiceModelKind,
  modelId: string,
): IVoiceModelInstalled | undefined => {
  const target = modelId.trim();
  if (!target) return undefined;
  return installed.find(item =>
    item.kind === kind
    && (item.modelId === target || item.id === target));
};

export const defaultVoiceEngineForKind = (kind: TVoiceModelKind): TVoiceModelEngine =>
  VOICE_MODEL_ENGINES_BY_KIND[kind][0]!;

export const isVoiceEngineForKind = (kind: TVoiceModelKind, engine: TVoiceModelEngine): boolean =>
  VOICE_MODEL_ENGINES_BY_KIND[kind].includes(engine);

export const resolveVoiceEngineForKind = (
  kind: TVoiceModelKind,
  currentEngine: TVoiceModelEngine,
): TVoiceModelEngine => (isVoiceEngineForKind(kind, currentEngine) ? currentEngine : defaultVoiceEngineForKind(kind));

export const filterModelsByKind = <T extends { kind: TVoiceModelKind }>(
  items: readonly T[],
  filter: TVoiceModelFilter,
): T[] => (filter === 'all' ? [...items] : items.filter(item => item.kind === filter));

export const groupModelsByKind = <T extends { kind: TVoiceModelKind }>(
  items: readonly T[],
): Record<TVoiceModelKind, T[]> => {
  const groups: Record<TVoiceModelKind, T[]> = { asr: [], tts: [], llm: [] };
  for (const item of items) groups[item.kind].push(item);
  return groups;
};

export const getCatalogModelAction = (entry: IVoiceModelCatalogEntry): TVoiceCatalogAction => {
  if (entry.source.type === 'ollama') return 'pull';
  if (entry.source.type === 'external') return 'external';
  return 'install';
};

export const catalogEntryTargetIds = (entry: IVoiceModelCatalogEntry): string[] => {
  const ids = new Set<string>([entry.id]);
  if (entry.source.type === 'ollama') ids.add(entry.source.model);
  return [...ids];
};

export const findInstalledForCatalogEntry = (
  entry: IVoiceModelCatalogEntry,
  installed: readonly IVoiceModelInstalled[],
): IVoiceModelInstalled | undefined =>
  installed.find(item =>
    item.id === entry.id
    || (
      entry.kind === item.kind
      && entry.engine === item.engine
      && typeof entry.modelId === 'string'
      && entry.modelId.length > 0
      && item.modelId === entry.modelId
    )
    || (
      entry.source.type === 'ollama'
      && item.engine === 'ollama'
      && (item.ollamaName === entry.source.model || item.modelId === entry.source.model)
    ));

export const isCatalogModelInstalled = (
  entry: IVoiceModelCatalogEntry,
  installed: readonly IVoiceModelInstalled[],
): boolean => Boolean(findInstalledForCatalogEntry(entry, installed));

export const findRunningOperation = (
  operations: readonly IVoiceModelOperation[],
  targetIds: readonly string[],
): IVoiceModelOperation | undefined =>
  operations.find(operation =>
    operation.status === 'running'
    && typeof operation.targetId === 'string'
    && targetIds.includes(operation.targetId));

export const findLatestOperation = (
  operations: readonly IVoiceModelOperation[],
  targetIds: readonly string[],
): IVoiceModelOperation | undefined =>
  operations.find(operation =>
    typeof operation.targetId === 'string'
    && targetIds.includes(operation.targetId));

export const findLatestFailedOperation = (
  operations: readonly IVoiceModelOperation[],
  targetIds: readonly string[],
): IVoiceModelOperation | undefined => {
  const latest = findLatestOperation(operations, targetIds);
  return latest?.status === 'error' ? latest : undefined;
};

export const voiceOperationStatusLabelKey = (status: IVoiceModelOperation['status']): string =>
  `voice.pages.models.operations.status.${status}`;

export const operationPercent = (operation: IVoiceModelOperation): number | undefined => {
  if (typeof operation.percent === 'number' && Number.isFinite(operation.percent)) {
    return Math.max(0, Math.min(100, operation.percent));
  }
  if (
    typeof operation.totalBytes === 'number'
    && operation.totalBytes > 0
    && typeof operation.receivedBytes === 'number'
    && Number.isFinite(operation.receivedBytes)
  ) {
    return Math.max(0, Math.min(100, Math.round((operation.receivedBytes / operation.totalBytes) * 100)));
  }
  return undefined;
};

export const uploadProgressPercent = (progress: IVoiceModelUploadProgress): number | undefined => {
  if (typeof progress.percent === 'number' && Number.isFinite(progress.percent)) {
    return Math.max(0, Math.min(100, Math.round(progress.percent)));
  }
  if (typeof progress.total === 'number' && progress.total > 0) {
    return Math.max(0, Math.min(100, Math.round((progress.loaded / progress.total) * 100)));
  }
  return undefined;
};

export const buildUploadQuery = (meta: IVoiceModelUploadMeta): string => {
  const params = new URLSearchParams();
  params.set('kind', meta.kind);
  params.set('engine', meta.engine);
  params.set('filename', meta.filename);
  if (meta.id?.trim()) params.set('id', meta.id.trim());
  if (meta.name?.trim()) params.set('name', meta.name.trim());
  if (meta.acceptLicense === true) params.set('acceptLicense', 'true');
  return params.toString();
};

export const voiceKindLabelKey = (kind: TVoiceModelKind): string =>
  `voice.pages.models.kinds.${kind}`;

export const voiceEngineLabelKey = (engine: TVoiceModelEngine): string => {
  if (engine === 'llama.cpp') return 'voice.pages.models.engines.llamaCpp';
  if (engine === 'openai-compatible') return 'voice.pages.models.engines.openaiCompatible';
  return `voice.pages.models.engines.${engine}`;
};

export const voicePriceLabelKey = (price: TVoiceModelPrice): string =>
  `voice.pages.models.prices.${price}`;

export const voiceCommercialLabelKey = (commercial: IVoiceModelLicense['commercial']): string =>
  `voice.pages.models.licenses.commercial.${commercial}`;

export const voiceSourceModeLabelKey = (mode: TVoiceModelSourceMode): string =>
  `voice.pages.models.add.sources.${mode}`;

export const voiceOperationTypeLabelKey = (type: IVoiceModelOperation['type']): string => {
  if (type === 'ollama-pull') return 'voice.pages.models.operations.types.ollamaPull';
  return `voice.pages.models.operations.types.${type}`;
};

export const voiceModelErrorKey = (code: string | undefined): string | undefined => {
  switch (code) {
    case 'LICENSE_ACCEPTANCE_REQUIRED':
      return 'voice.pages.models.errors.licenseRequired';
    case 'ALREADY_INSTALLED':
      return 'voice.pages.models.errors.alreadyInstalled';
    case 'UPLOAD_TOO_LARGE':
      return 'voice.pages.models.errors.uploadTooLarge';
    case 'UNSAFE_ARCHIVE_PATH':
      return 'voice.pages.models.errors.unsafeArchive';
    case 'SHA256_MISMATCH':
      return 'voice.pages.models.errors.shaMismatch';
    case 'BASE_MODEL_PROTECTED':
      return 'voice.pages.models.errors.baseProtected';
    case 'INVALID_MODEL_FILES':
      return 'voice.pages.models.errors.invalidModelFiles';
    case 'EXTERNAL_NOT_INSTALLABLE':
      return 'voice.pages.models.errors.externalNotInstallable';
    case 'OLLAMA_CREATE_FAILED':
      return 'voice.pages.models.errors.ollamaCreateFailed';
    case 'NOT_FOUND':
      return 'voice.pages.models.errors.notFound';
    default:
      return undefined;
  }
};
