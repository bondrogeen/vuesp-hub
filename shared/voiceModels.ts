export type TVoiceModelKind = 'asr' | 'tts' | 'llm';
export type TVoiceModelEngine =
  | 'sherpa'
  | 'whisper'
  | 'piper'
  | 'gigaedge'
  | 'ollama'
  | 'llama.cpp'
  | 'openai-compatible';
export type TVoiceModelPrice = 'free' | 'paid' | 'byol';

export interface IVoiceModelLicense {
  name: string;
  url?: string;
  commercial: 'yes' | 'no' | 'check';
  requiresAcceptance?: boolean;
  notes?: string;
}

export type TVoiceModelSource =
  | { type: 'archive'; url: string; sha256?: string; installDir: string; stripRoot?: boolean }
  | { type: 'files'; files: Array<{ url: string; path: string; sha256?: string }>; installDir: string }
  | { type: 'gigaedge'; engineUrl: string; modelRepo: string; modelRevision: string; installDir: string }
  | { type: 'ollama'; model: string }
  | { type: 'external'; urlHint?: string; notes?: string };

export interface IVoiceModelCatalogEntry {
  id: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  name: string;
  description: string;
  languages: string[];
  sizeBytes?: number;
  license: IVoiceModelLicense;
  price: TVoiceModelPrice;
  purchaseUrl?: string;
  base?: boolean;
  default?: boolean;
  tags?: string[];
  modelId?: string;
  voices?: string[];
  source: TVoiceModelSource;
}

export interface IVoiceModelInstalled {
  id: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  name: string;
  modelId: string;
  dir?: string;
  path?: string;
  sizeBytes: number;
  base?: boolean;
  managed?: boolean;
  licenseName?: string;
  installedAt?: string;
  voices?: string[];
  ollamaName?: string;
}

export interface IVoiceModelOperation {
  id: string;
  type: 'install' | 'upload' | 'import' | 'ollama-pull' | 'delete' | 'catalog';
  targetId?: string;
  status: 'running' | 'done' | 'error';
  phase?: string;
  receivedBytes?: number;
  totalBytes?: number;
  percent?: number;
  message?: string;
  error?: string;
  startedAt: number;
  finishedAt?: number;
  result?: unknown;
}

export interface IVoiceSystemInfo {
  cpu: string;
  cores: number;
  memoryTotalBytes: number;
  memoryFreeBytes: number;
  diskTotalBytes?: number;
  diskFreeBytes?: number;
  gpus: Array<{ name: string; memoryMb?: number }>;
  ollama: { url: string; ok: boolean; error?: string };
  modelsDir: string;
}

export interface IVoiceModelsCatalog {
  entries: IVoiceModelCatalogEntry[];
  updatedAt: string;
  source: 'builtin' | 'remote' | 'merged';
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

const SHERPA_ASR_RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const PIPER_RELEASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models';

const sherpaAsrArchive = (modelId: string): TVoiceModelSource => ({
  type: 'archive',
  url: `${SHERPA_ASR_RELEASE}/${modelId}.tar.bz2`,
  installDir: modelId,
  stripRoot: true,
});

const piperArchive = (modelId: string): TVoiceModelSource => ({
  type: 'archive',
  url: `${PIPER_RELEASE}/${modelId}.tar.bz2`,
  installDir: modelId,
  stripRoot: true,
});

const PARAKEET_LANGUAGES = [
  'bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de', 'el', 'hu', 'it',
  'lv', 'lt', 'mt', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'es', 'sv', 'uk',
];

const parakeetLicense = (): IVoiceModelLicense => ({
  name: 'CC-BY-4.0',
  url: 'https://creativecommons.org/licenses/by/4.0/',
  commercial: 'yes',
  requiresAcceptance: true,
  notes: 'CC BY 4.0: при использовании модели необходимо указать авторство и сослаться на лицензию.',
});

const piperEntry = (
  id: string,
  voice: string,
  name: string,
  license: IVoiceModelLicense,
  extra: { base?: boolean; default?: boolean; tags?: string[] } = {},
): IVoiceModelCatalogEntry => {
  const modelId = `vits-piper-ru_RU-${voice}-medium`;
  return {
    id,
    kind: 'tts',
    engine: 'piper',
    name,
    description: `Локальный русский голос piper (${voice}).`,
    languages: ['ru'],
    sizeBytes: 67 * MB,
    license,
    price: 'free',
    ...extra,
    modelId,
    voices: [voice],
    source: piperArchive(modelId),
  };
};

export const VOICE_MODEL_CATALOG: IVoiceModelCatalogEntry[] = [
  {
    id: 'asr-sherpa-small-ru-int8',
    kind: 'asr',
    engine: 'sherpa',
    name: 'Zipformer small RU (int8)',
    description: 'Быстрая русская streaming-модель sherpa-onnx zipformer.',
    languages: ['ru'],
    sizeBytes: 24 * MB,
    license: {
      name: 'Apache-2.0',
      commercial: 'yes',
      notes: 'См. лицензию модели и репозитория sherpa-onnx.',
    },
    price: 'free',
    base: true,
    default: true,
    tags: ['streaming', 'recommended'],
    modelId: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16',
    source: sherpaAsrArchive('sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16'),
  },
  {
    id: 'asr-sherpa-small-ru-fp32',
    kind: 'asr',
    engine: 'sherpa',
    name: 'Zipformer small RU (fp32)',
    description: 'Русская streaming-модель sherpa-onnx zipformer без int8-квантования.',
    languages: ['ru'],
    sizeBytes: 90 * MB,
    license: {
      name: 'Apache-2.0',
      commercial: 'yes',
      notes: 'См. лицензию модели и репозитория sherpa-onnx.',
    },
    price: 'free',
    tags: ['streaming'],
    modelId: 'sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16',
    source: sherpaAsrArchive('sherpa-onnx-streaming-zipformer-small-ru-vosk-2025-08-16'),
  },
  {
    id: 'asr-gigaam-v4-ru-en',
    kind: 'asr',
    engine: 'sherpa',
    name: 'GigaAM v4 RU+EN',
    description: 'Билингвальная offline-модель NeMo transducer с пунктуацией (русский и английский, включая смешанные фразы).',
    languages: ['ru', 'en'],
    sizeBytes: 167 * MB,
    license: {
      name: 'MIT',
      commercial: 'yes',
      notes: 'Offline NeMo transducer, поддерживает русскую и английскую речь.',
    },
    price: 'free',
    tags: ['offline', 'bilingual', 'punctuation'],
    modelId: 'sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28',
    source: sherpaAsrArchive('sherpa-onnx-nemo-transducer-punct-giga-am-v4-ru-en-2026-11-28'),
  },
  {
    id: 'asr-parakeet-tdt-v3',
    kind: 'asr',
    engine: 'sherpa',
    name: 'Parakeet TDT 0.6B v3 (25 языков)',
    description: 'Быстрая мультиязычная offline-модель NeMo Parakeet TDT 0.6B v3: русский, английский и ещё 23 европейских языка с автоматическим определением языка.',
    languages: [...PARAKEET_LANGUAGES],
    sizeBytes: 500 * MB,
    license: parakeetLicense(),
    price: 'free',
    tags: ['multilingual', 'fast'],
    modelId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8',
    source: sherpaAsrArchive('sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8'),
  },
  {
    id: 'asr-parakeet-ultra',
    kind: 'asr',
    engine: 'sherpa',
    name: 'Parakeet Ultra (25 языков)',
    description: 'Максимальная точность среди европейских моделей: offline NeMo Parakeet TDT 0.6B Ultra, 25 языков, включая русский.',
    languages: [...PARAKEET_LANGUAGES],
    sizeBytes: 500 * MB,
    license: parakeetLicense(),
    price: 'free',
    tags: ['multilingual', 'accurate'],
    modelId: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8',
    source: sherpaAsrArchive('sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8'),
  },
  ...[
    ['tiny', 111],
    ['base', 198],
    ['small', 610],
    ['turbo', 538],
  ].map(([variant, size]) => {
    const modelId = `sherpa-onnx-whisper-${variant}`;
    return {
      id: `asr-whisper-${variant}`,
      kind: 'asr' as const,
      engine: 'whisper' as const,
      name: `Whisper ${variant}`,
      description: `Многоязычная модель Whisper (${variant}) в формате sherpa-onnx.`,
      languages: ['ru', 'en'],
      sizeBytes: Number(size) * MB,
      license: { name: 'MIT', commercial: 'yes' },
      price: 'free' as const,
      tags: ['multilingual', 'whisper', 'offline'],
      modelId,
      source: sherpaAsrArchive(modelId),
    } satisfies IVoiceModelCatalogEntry;
  }),
  piperEntry('tts-piper-dmitri', 'dmitri', 'Piper RU — dmitri', {
    name: 'CC0-1.0',
    commercial: 'yes',
  }, { base: true, default: true, tags: ['recommended'] }),
  piperEntry('tts-piper-denis', 'denis', 'Piper RU — denis', {
    name: 'CC0-1.0',
    commercial: 'yes',
  }),
  piperEntry('tts-piper-irina', 'irina', 'Piper RU — irina', {
    name: 'Unknown (см. MODEL_CARD)',
    commercial: 'check',
    requiresAcceptance: true,
    notes: 'Лицензия не указана явно; проверьте MODEL_CARD модели перед использованием.',
  }),
  piperEntry('tts-piper-ruslan', 'ruslan', 'Piper RU — ruslan', {
    name: 'CC BY-NC-SA 4.0',
    url: 'https://creativecommons.org/licenses/by-nc-sa/4.0/',
    commercial: 'no',
    requiresAcceptance: true,
    notes: 'Некоммерческая лицензия: не используйте в коммерческих целях.',
  }),
  {
    id: 'tts-gigaedge',
    kind: 'tts',
    engine: 'gigaedge',
    name: 'GigaEdge TTS (ru-giga-f01 / ru-giga-m01)',
    description: 'Локальный GigaEdge TTS через kesha-engine, 24 кГц, женский и мужской голоса.',
    languages: ['ru'],
    sizeBytes: 300 * MB,
    license: {
      name: 'MIT + другие (NOTICE)',
      commercial: 'check',
      requiresAcceptance: true,
      notes: 'Голосовые графы под MIT, остальные файлы — по NOTICE и licenses/ в каталоге модели.',
    },
    price: 'free',
    modelId: 'gigaedge-ru',
    voices: ['ru-giga-f01', 'ru-giga-m01'],
    tags: ['24kHz'],
    source: {
      type: 'gigaedge',
      engineUrl: 'https://github.com/drakulavich/kesha-voice-kit/releases/download/v2.13.0/kesha-engine-linux-x64',
      modelRepo: 'drakulavich/gigaedge-tts-ru',
      modelRevision: '0b6d567ae88685474b1cac4e4b25c5706f50d8c4',
      installDir: 'gigaedge-ru',
    },
  },
  {
    id: 'llm-ollama-qwen25-7b',
    kind: 'llm',
    engine: 'ollama',
    name: 'Qwen2.5 7B Instruct',
    description: 'Локальная LLM для голосового ассистента через Ollama.',
    languages: ['ru', 'en'],
    sizeBytes: 4.7 * GB,
    license: { name: 'Apache-2.0', commercial: 'yes' },
    price: 'free',
    base: true,
    default: true,
    tags: ['recommended', 'llm'],
    modelId: 'qwen2.5:7b-instruct',
    source: { type: 'ollama', model: 'qwen2.5:7b-instruct' },
  },
  {
    id: 'llm-ollama-qwen3-8b',
    kind: 'llm',
    engine: 'ollama',
    name: 'Qwen3 8B',
    description: 'Локальная LLM Qwen3 8B через Ollama.',
    languages: ['ru', 'en'],
    sizeBytes: 5.2 * GB,
    license: { name: 'Apache-2.0', commercial: 'yes' },
    price: 'free',
    modelId: 'qwen3:8b',
    source: { type: 'ollama', model: 'qwen3:8b' },
  },
  {
    id: 'llm-ollama-llama31-8b',
    kind: 'llm',
    engine: 'ollama',
    name: 'Llama 3.1 8B',
    description: 'Локальная LLM Llama 3.1 8B через Ollama.',
    languages: ['ru', 'en'],
    sizeBytes: 4.9 * GB,
    license: {
      name: 'Llama 3.1 Community License',
      commercial: 'check',
      requiresAcceptance: true,
    },
    price: 'free',
    modelId: 'llama3.1:8b',
    source: { type: 'ollama', model: 'llama3.1:8b' },
  },
  {
    id: 'llm-ollama-mistral-7b',
    kind: 'llm',
    engine: 'ollama',
    name: 'Mistral 7B',
    description: 'Локальная LLM Mistral 7B через Ollama.',
    languages: ['en'],
    sizeBytes: 4.1 * GB,
    license: { name: 'Apache-2.0', commercial: 'yes' },
    price: 'free',
    modelId: 'mistral:7b',
    source: { type: 'ollama', model: 'mistral:7b' },
  },
  {
    id: 'llm-ollama-gemma2-9b',
    kind: 'llm',
    engine: 'ollama',
    name: 'Gemma 2 9B',
    description: 'Локальная LLM Gemma 2 9B через Ollama.',
    languages: ['ru', 'en'],
    sizeBytes: 5.4 * GB,
    license: {
      name: 'Gemma Terms of Use',
      commercial: 'check',
      requiresAcceptance: true,
    },
    price: 'free',
    modelId: 'gemma2:9b',
    source: { type: 'ollama', model: 'gemma2:9b' },
  },
  {
    id: 'llm-custom-byol',
    kind: 'llm',
    engine: 'llama.cpp',
    name: 'Своя LLM (GGUF / Ollama / llama.cpp)',
    description: 'Загрузите GGUF-файл или подключите собственный Ollama/OpenAI-compatible сервер.',
    languages: ['ru', 'en'],
    license: {
      name: 'BYOL',
      commercial: 'check',
      notes: 'Лицензия зависит от выбранной модели; проверьте её самостоятельно.',
    },
    price: 'byol',
    tags: ['byol', 'custom'],
    source: {
      type: 'external',
      notes: 'Загрузите GGUF через /upload или /install-url или укажите внешний OpenAI-compatible сервер в настройках LLM.',
    },
  },
  {
    id: 'asr-custom-byol',
    kind: 'asr',
    engine: 'sherpa',
    name: 'Своя ASR-модель (архив/путь)',
    description: 'Загрузите архив или укажите путь к собственной ASR-модели sherpa-onnx/Whisper.',
    languages: ['ru', 'en'],
    license: {
      name: 'BYOL',
      commercial: 'check',
      notes: 'Лицензия зависит от выбранной модели; проверьте её самостоятельно.',
    },
    price: 'byol',
    tags: ['byol', 'custom'],
    source: {
      type: 'external',
      notes: 'Используйте /upload или /import; автоматическая загрузка для BYOL-записей не выполняется.',
    },
  },
  {
    id: 'tts-custom-byol',
    kind: 'tts',
    engine: 'piper',
    name: 'Свой TTS-голос (piper/GigaEdge)',
    description: 'Загрузите архив или укажите путь к собственному голосу piper или GigaEdge.',
    languages: ['ru', 'en'],
    license: {
      name: 'BYOL',
      commercial: 'check',
      notes: 'Лицензия зависит от выбранной модели/голоса; проверьте её самостоятельно.',
    },
    price: 'byol',
    tags: ['byol', 'custom'],
    source: {
      type: 'external',
      notes: 'Используйте /upload или /import; автоматическая загрузка для BYOL-записей не выполняется.',
    },
  },
];
