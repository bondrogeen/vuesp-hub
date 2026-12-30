/* eslint-disable @typescript-eslint/no-require-imports -- worker_threads entry is plain CommonJS loaded by path */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { parentPort, workerData } = require('node:worker_threads');

let sherpa = null;
let sherpaLoadError = '';
try {
  sherpa = require('sherpa-onnx-node');
} catch (error) {
  sherpaLoadError = error instanceof Error ? error.message : String(error);
}

const DEFAULT_ASR_MODEL = 'sherpa-onnx-streaming-zipformer-small-ru-vosk-int8-2025-08-16';
const DEFAULT_TTS_MODEL = 'vits-piper-ru_RU-dmitri-medium';
const DEFAULT_TTS_VOICE = 'dmitri';
const GIGAEDGE_MODEL = 'gigaedge-ru';
const GIGAEDGE_VOICES = ['ru-giga-f01', 'ru-giga-m01'];
const DEFAULT_GIGAEDGE_VOICE = 'ru-giga-f01';
const GIGAEDGE_TIMEOUT_MS = 25_000;
const TARGET_SAMPLE_RATE = 16_000;
// Keep in sync with server/modules/voice/piperPhonemize.ts (separate copy in this CJS worker).
const PIPER_PHONEMIZE_VERSION = '1.6.1';

const voiceRoot = path.join(os.homedir(), '.local', 'share', 'vuesp-voice');
const modelsDir = path.resolve(workerData && workerData.modelsDir ? workerData.modelsDir : path.join(voiceRoot, 'models'));
const componentsDir = path.resolve(
  workerData && workerData.componentsDir ? workerData.componentsDir : path.join(voiceRoot, 'components'),
);
const keshaEngine = path.resolve(
  workerData && workerData.keshaEngine
    ? workerData.keshaEngine
    : path.join(voiceRoot, 'kesha', 'kesha-engine'),
);
const keshaCache = path.resolve(
  workerData && workerData.keshaCache
    ? workerData.keshaCache
    : path.join(voiceRoot, 'kesha-cache'),
);

class VoiceWorkerError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'VoiceWorkerError';
    this.code = code;
    if (status) this.status = status;
  }
}

const fail = (message, code, status) => {
  throw new VoiceWorkerError(message, code, status);
};

const errorMessage = error => (error instanceof Error ? error.message : String(error));

const requireSherpa = () => {
  if (!sherpa) {
    fail(
      `sherpa-onnx runtime is not available: ${sherpaLoadError || 'module failed to load'}`,
      'sherpa_unavailable',
      503,
    );
  }
  return sherpa;
};

const isRecord = value => typeof value === 'object' && value !== null && !Array.isArray(value);

const isDirectory = directory => {
  try {
    return fs.statSync(directory).isDirectory();
  } catch {
    return false;
  }
};

const isFile = filePath => {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
};

const isExecutableFile = filePath => {
  try {
    const info = fs.statSync(filePath);
    if (!info.isFile()) return false;
    if (process.platform === 'win32') return true;
    return (info.mode & 0o111) !== 0;
  } catch {
    return false;
  }
};

const readDirents = directory => {
  try {
    return fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return [];
  }
};

const listFileNames = directory =>
  readDirents(directory).filter(entry => entry.isFile()).map(entry => entry.name);

const listDirNames = directory =>
  readDirents(directory).filter(entry => entry.isDirectory()).map(entry => entry.name);

const safeModelDir = name => {
  const cleaned = typeof name === 'string' ? name.trim() : '';
  if (!cleaned || cleaned === '.' || cleaned === '..' || cleaned.includes('/') || cleaned.includes('\\')) {
    fail('invalid model name', 'invalid_model', 400);
  }
  const root = path.resolve(modelsDir);
  const directory = path.resolve(root, cleaned);
  if (path.dirname(directory) !== root) fail('invalid model name', 'invalid_model', 400);
  if (!isDirectory(directory)) {
    fail(`Model is not installed: ${cleaned}. Install it in the voice models catalog.`, 'model_missing', 404);
  }
  return directory;
};

const findFile = (directory, names) => {
  for (const name of names) {
    const candidate = path.join(directory, name);
    if (isFile(candidate)) return candidate;
  }
  return null;
};

const isInt8Onnx = name => name.includes('.int8.') || name.endsWith('.int8.onnx');

const pickOnnx = (directory, prefix, preferInt8) => {
  const matches = listFileNames(directory)
    .filter(name => name.startsWith(prefix) && name.endsWith('.onnx'))
    .sort();
  if (!matches.length) return null;
  const int8 = matches.filter(isInt8Onnx);
  const regular = matches.filter(name => !isInt8Onnx(name));
  if (preferInt8 && int8.length) return path.join(directory, int8[int8.length - 1]);
  if (regular.length) return path.join(directory, regular[regular.length - 1]);
  return path.join(directory, matches[matches.length - 1]);
};

const pickGlobFile = (directory, predicate, preferInt8) => {
  const matches = listFileNames(directory).filter(predicate).sort();
  if (!matches.length) return null;
  const int8 = matches.filter(isInt8Onnx);
  const regular = matches.filter(name => !isInt8Onnx(name));
  if (preferInt8 && int8.length) return path.join(directory, int8[0]);
  if (regular.length) return path.join(directory, regular[0]);
  return path.join(directory, matches[0]);
};

const findWhisperFiles = (directory, model) => {
  const encoder = pickGlobFile(directory, name => name.includes('encoder') && name.endsWith('.onnx'), true);
  const decoder = pickGlobFile(directory, name => name.includes('decoder') && name.endsWith('.onnx'), true);
  const tokens = pickGlobFile(directory, name => name.includes('tokens') && name.endsWith('.txt'), false);
  if (!encoder || !decoder || !tokens) {
    fail(`Whisper onnx files not found in model ${model}`, 'model_missing', 404);
  }
  return { encoder, decoder, tokens };
};

const asrFiles = model => {
  const directory = safeModelDir(model);
  const tokens = findFile(directory, ['tokens.txt']);
  if (!tokens) fail(`tokens.txt not found in model ${model}`, 'model_missing', 404);
  const preferInt8 = model.toLowerCase().includes('int8');
  const encoder = pickOnnx(directory, 'encoder', preferInt8);
  const decoder = pickOnnx(directory, 'decoder', preferInt8);
  const joiner = pickOnnx(directory, 'joiner', preferInt8);
  if (!encoder || !decoder || !joiner) {
    fail(`ASR onnx files not found in model ${model}`, 'model_missing', 404);
  }
  return { directory, tokens, encoder, decoder, joiner };
};

const isWhisperModel = model => String(model || '').trim().toLowerCase().includes('whisper');

const isOfflineAsrModel = model => {
  const key = String(model || '').trim().toLowerCase();
  return key.includes('giga-am') || key.includes('nemo');
};

const resampleLinear = (samples, inputRate, outputRate) => {
  if (inputRate === outputRate || samples.length === 0) return samples;
  const duration = samples.length / inputRate;
  const outputSize = Math.max(1, Math.round(duration * outputRate));
  const output = new Float32Array(outputSize);
  const step = inputRate / outputRate;
  const lastIndex = samples.length - 1;
  for (let index = 0; index < outputSize; index += 1) {
    const position = index * step;
    const base = Math.floor(position);
    const low = Math.min(base, lastIndex);
    const high = Math.min(low + 1, lastIndex);
    const fraction = position - base;
    output[index] = samples[low] * (1 - fraction) + samples[high] * fraction;
  }
  return output;
};

const pcm16ToFloat16k = (pcm, sampleRate) => {
  const usable = pcm.length - (pcm.length % 2);
  if (usable <= 0) return new Float32Array(0);
  const sampleCount = usable / 2;
  let samples = new Float32Array(sampleCount);
  for (let index = 0; index < sampleCount; index += 1) {
    samples[index] = pcm.readInt16LE(index * 2) / 32768;
  }
  if (sampleRate && sampleRate !== TARGET_SAMPLE_RATE) {
    samples = resampleLinear(samples, sampleRate, TARGET_SAMPLE_RATE);
  }
  return samples;
};

const streamingCache = new Map();
const offlineCache = new Map();
const whisperCache = new Map();
const ttsCache = new Map();
const phonemizerCache = new Map();

const loadStreamingRecognizer = model => {
  const cached = streamingCache.get(model);
  if (cached) return cached;
  const runtime = requireSherpa();
  const files = asrFiles(model);
  let recognizer;
  try {
    recognizer = new runtime.OnlineRecognizer({
      featConfig: { sampleRate: TARGET_SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
        tokens: files.tokens,
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
      decodingMethod: 'greedy_search',
    });
  } catch (error) {
    fail(`ASR model failed to load: ${errorMessage(error)}`, 'model_load_failed', 500);
  }
  streamingCache.set(model, recognizer);
  return recognizer;
};

const loadOfflineRecognizer = model => {
  const cached = offlineCache.get(model);
  if (cached) return cached;
  const runtime = requireSherpa();
  const files = asrFiles(model);
  let recognizer;
  try {
    recognizer = new runtime.OfflineRecognizer({
      featConfig: { sampleRate: TARGET_SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        transducer: { encoder: files.encoder, decoder: files.decoder, joiner: files.joiner },
        modelType: 'nemo_transducer',
        tokens: files.tokens,
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
    });
  } catch (error) {
    fail(`Offline ASR model failed to load: ${errorMessage(error)}`, 'model_load_failed', 500);
  }
  offlineCache.set(model, recognizer);
  return recognizer;
};

const whisperCacheKey = (model, language) => `${model}\u0000${language}`;

const loadWhisperRecognizer = (model, language) => {
  const rawLanguage = typeof language === 'string' ? language.trim() : '';
  const requestedLanguage = rawLanguage.toLowerCase() === 'auto' ? '' : rawLanguage;
  const requestedKey = whisperCacheKey(model, requestedLanguage);
  const cached = whisperCache.get(requestedKey);
  if (cached) return cached;
  const runtime = requireSherpa();
  const directory = safeModelDir(model);
  const files = findWhisperFiles(directory, model);
  const create = lang => new runtime.OfflineRecognizer({
    featConfig: { sampleRate: TARGET_SAMPLE_RATE, featureDim: 80 },
    modelConfig: {
      whisper: {
        encoder: files.encoder,
        decoder: files.decoder,
        language: lang,
        task: 'transcribe',
      },
      tokens: files.tokens,
      numThreads: 2,
      provider: 'cpu',
      debug: 0,
    },
  });
  let recognizer;
  let languageUsed = requestedLanguage;
  try {
    recognizer = create(requestedLanguage);
  } catch (error) {
    if (requestedLanguage) {
      fail(`Whisper model failed to load: ${errorMessage(error)}`, 'model_load_failed', 500);
    }
    languageUsed = 'ru';
    try {
      recognizer = create('ru');
    } catch (fallbackError) {
      fail(`Whisper model failed to load: ${errorMessage(fallbackError)}`, 'model_load_failed', 500);
    }
  }
  whisperCache.set(whisperCacheKey(model, languageUsed), recognizer);
  if (languageUsed !== requestedLanguage) whisperCache.set(requestedKey, recognizer);
  return recognizer;
};

const transcribe = payload => {
  if (!isRecord(payload)) fail('transcribe payload must be an object', 'invalid_request', 400);
  let pcm;
  if (typeof payload.pcm === 'string') {
    pcm = Buffer.from(payload.pcm, 'base64');
  } else if (payload.pcm instanceof Uint8Array || Buffer.isBuffer(payload.pcm)) {
    pcm = Buffer.isBuffer(payload.pcm)
      ? payload.pcm
      : Buffer.from(payload.pcm.buffer, payload.pcm.byteOffset, payload.pcm.byteLength);
  } else if (Array.isArray(payload.pcm)) {
    pcm = Buffer.from(payload.pcm);
  } else {
    fail('pcm data is required', 'invalid_request', 400);
  }
  if (!pcm.length) return { text: '' };
  if (pcm.length < 2) fail('pcm is empty', 'invalid_request', 400);

  const rawRate = payload.sampleRate === undefined ? TARGET_SAMPLE_RATE : Number(payload.sampleRate);
  if (!Number.isFinite(rawRate) || rawRate <= 0 || rawRate > 192_000) {
    fail('sampleRate is out of range', 'invalid_request', 400);
  }
  const sampleRate = Math.round(rawRate);
  const model = typeof payload.model === 'string' && payload.model.trim()
    ? payload.model.trim()
    : DEFAULT_ASR_MODEL;
  const language = typeof payload.language === 'string' ? payload.language : 'ru';
  const samples = pcm16ToFloat16k(pcm, sampleRate);
  if (!samples.length) return { text: '' };

  if (isWhisperModel(model)) {
    const recognizer = loadWhisperRecognizer(model, language);
    try {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: TARGET_SAMPLE_RATE, samples });
      recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      return { text: String(result && result.text ? result.text : '').trim() };
    } catch (error) {
      fail(`Whisper transcription failed: ${errorMessage(error)}`, 'asr_failed', 500);
    }
  }

  if (isOfflineAsrModel(model)) {
    const recognizer = loadOfflineRecognizer(model);
    try {
      const stream = recognizer.createStream();
      stream.acceptWaveform({ sampleRate: TARGET_SAMPLE_RATE, samples });
      recognizer.decode(stream);
      const result = recognizer.getResult(stream);
      return { text: String(result && result.text ? result.text : '').trim() };
    } catch (error) {
      fail(`ASR transcription failed: ${errorMessage(error)}`, 'asr_failed', 500);
    }
  }

  const recognizer = loadStreamingRecognizer(model);
  try {
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: TARGET_SAMPLE_RATE, samples });
    const tail = new Float32Array(Math.floor(0.5 * TARGET_SAMPLE_RATE));
    stream.acceptWaveform({ sampleRate: TARGET_SAMPLE_RATE, samples: tail });
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    stream.inputFinished();
    while (recognizer.isReady(stream)) recognizer.decode(stream);
    const result = recognizer.getResult(stream);
    return { text: String(result && result.text ? result.text : '').trim() };
  } catch (error) {
    fail(`Streaming ASR failed: ${errorMessage(error)}`, 'asr_failed', 500);
  }
};

const isGigaEdgeRequest = (model, voice) => {
  const modelKey = String(model || '').trim().toLowerCase();
  const voiceKey = String(voice || '').trim().toLowerCase();
  return modelKey.startsWith('gigaedge') || voiceKey.startsWith('ru-giga-');
};

const parseWavToPcm16 = data => {
  if (data.length < 12 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') {
    fail('GigaEdge returned an invalid WAV file', 'synthesis_failed', 500);
  }
  let offset = 12;
  let audioFormat = 0;
  let channels = 1;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4);
    const size = data.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ' && body + 16 <= data.length) {
      audioFormat = data.readUInt16LE(body);
      channels = data.readUInt16LE(body + 2);
      sampleRate = data.readUInt32LE(body + 4);
      bitsPerSample = data.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataStart = body;
      dataSize = Math.min(size, data.length - body);
      break;
    }
    offset = body + size + (size % 2);
  }
  if (dataStart < 0 || sampleRate <= 0) fail('GigaEdge WAV has no audio data', 'synthesis_failed', 500);
  if (channels <= 0 || channels > 8) {
    fail(`GigaEdge WAV has invalid channel count: ${channels}`, 'synthesis_failed', 500);
  }
  if (sampleRate <= 0 || sampleRate > 192_000) {
    fail(`GigaEdge WAV has invalid sample rate: ${sampleRate}`, 'synthesis_failed', 500);
  }
  const raw = data.subarray(dataStart, dataStart + dataSize);
  if (!raw.length) fail('GigaEdge returned empty audio', 'synthesis_failed', 500);

  let samples;
  if (audioFormat === 3) {
    if (bitsPerSample !== 32) {
      fail(`GigaEdge float WAV has unsupported bit depth: ${bitsPerSample}`, 'synthesis_failed', 500);
    }
    const frameBytes = 4 * channels;
    const usable = raw.length - (raw.length % frameBytes);
    if (!usable) fail('GigaEdge returned empty audio', 'synthesis_failed', 500);
    const frameCount = Math.floor(usable / frameBytes);
    samples = new Float32Array(frameCount * channels);
    for (let index = 0; index < frameCount * channels; index += 1) {
      samples[index] = raw.readFloatLE(index * 4);
    }
  } else if (audioFormat === 1) {
    if (bitsPerSample !== 16) {
      fail(`GigaEdge PCM WAV has unsupported bit depth: ${bitsPerSample}`, 'synthesis_failed', 500);
    }
    const frameBytes = 2 * channels;
    const usable = raw.length - (raw.length % frameBytes);
    if (!usable) fail('GigaEdge returned empty audio', 'synthesis_failed', 500);
    const frameCount = Math.floor(usable / frameBytes);
    samples = new Float32Array(frameCount * channels);
    for (let index = 0; index < frameCount * channels; index += 1) {
      samples[index] = raw.readInt16LE(index * 2) / 32768;
    }
  } else {
    fail(
      `GigaEdge WAV format is not supported (format=${audioFormat}, bits=${bitsPerSample})`,
      'synthesis_failed',
      500,
    );
  }

  let mono;
  if (channels > 1) {
    const frames = Math.floor(samples.length / channels);
    if (frames <= 0) fail('GigaEdge returned empty audio', 'synthesis_failed', 500);
    mono = new Float32Array(frames);
    for (let frame = 0; frame < frames; frame += 1) {
      let sum = 0;
      for (let channel = 0; channel < channels; channel += 1) {
        sum += samples[frame * channels + channel];
      }
      mono[frame] = sum / channels;
    }
  } else {
    mono = samples;
  }
  if (!mono.length) fail('GigaEdge returned empty audio', 'synthesis_failed', 500);

  const pcm = Buffer.alloc(mono.length * 2);
  for (let index = 0; index < mono.length; index += 1) {
    let value = mono[index];
    if (!Number.isFinite(value)) value = Number.isNaN(value) ? 0 : value > 0 ? 1 : -1;
    value = Math.max(-1, Math.min(1, value));
    const sample = Math.round(value < 0 ? value * 32768 : value * 32767);
    pcm.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), index * 2);
  }
  return { pcm, sampleRate };
};

const runKeshaEngine = (args, inputText) =>
  new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(keshaEngine, args, {
        env: { ...process.env, KESHA_CACHE_DIR: keshaCache },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(new VoiceWorkerError(`GigaEdge engine failed to start: ${errorMessage(error)}`, 'engine_missing', 503));
      return;
    }
    const stdout = [];
    const stderr = [];
    let settled = false;
    let timedOut = false;
    const finish = (error, code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }
      resolve({
        code,
        stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'),
        timedOut,
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // Ignore kill failure.
      }
    }, GIGAEDGE_TIMEOUT_MS);
    timer.unref?.();
    child.stdout.on('data', chunk => stdout.push(Buffer.from(chunk)));
    child.stderr.on('data', chunk => stderr.push(Buffer.from(chunk)));
    child.on('error', error => {
      finish(new VoiceWorkerError(`GigaEdge engine failed to start: ${errorMessage(error)}`, 'engine_missing', 503));
    });
    child.on('close', code => finish(null, code === null ? -1 : code));
    try {
      child.stdin.end(inputText, 'utf8');
    } catch {
      // The child may have exited before reading stdin.
    }
  });

const synthesizeGigaEdge = async (text, voice, speed) => {
  const requestedVoice = (typeof voice === 'string' ? voice.trim() : '') || DEFAULT_GIGAEDGE_VOICE;
  if (!GIGAEDGE_VOICES.includes(requestedVoice)) {
    fail(
      `unknown GigaEdge voice: ${requestedVoice}; expected one of ${GIGAEDGE_VOICES.join(', ')}`,
      'invalid_model',
      400,
    );
  }
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    fail('GigaEdge TTS is supported only on linux-x64', 'unsupported', 503);
  }
  if (!isExecutableFile(keshaEngine)) {
    fail(`GigaEdge engine is not available: ${keshaEngine}`, 'engine_missing', 503);
  }
  const modelDir = path.join(keshaCache, 'models', GIGAEDGE_MODEL);
  if (!isDirectory(modelDir)) {
    fail(`GigaEdge model is not available: ${modelDir}`, 'model_missing', 503);
  }
  const rawSpeed = Number(speed);
  const rate = Math.min(2, Math.max(0.5, Number.isFinite(rawSpeed) ? rawSpeed : 1));
  const outPath = path.join(os.tmpdir(), `vuesp-giga-${randomUUID()}.wav`);
  try {
    const result = await runKeshaEngine(
      ['say', '--voice', requestedVoice, '--rate', rate.toFixed(3), '--out', outPath],
      text,
    );
    if (result.timedOut) {
      fail(`GigaEdge synthesis timed out after ${GIGAEDGE_TIMEOUT_MS / 1000}s`, 'timeout', 504);
    }
    if (result.code !== 0) {
      const detail = (result.stderr || result.stdout || `exit code ${result.code}`).trim().slice(0, 500);
      fail(`GigaEdge synthesis failed: ${detail}`, 'synthesis_failed', 500);
    }
    let wavData;
    try {
      wavData = fs.readFileSync(outPath);
    } catch (error) {
      fail(`GigaEdge output could not be read: ${errorMessage(error)}`, 'synthesis_failed', 500);
    }
    if (!wavData.length) fail('GigaEdge produced no audio', 'synthesis_failed', 500);
    return parseWavToPcm16(wavData);
  } finally {
    try {
      fs.rmSync(outPath, { force: true });
    } catch {
      // Ignore cleanup failure.
    }
  }
};

const resolveTtsModelDir = (model, voice) => {
  const trimmedModel = typeof model === 'string' ? model.trim() : '';
  if (trimmedModel) return { modelName: trimmedModel, directory: safeModelDir(trimmedModel) };
  const voiceKey = (typeof voice === 'string' && voice.trim() ? voice.trim() : DEFAULT_TTS_VOICE).toLowerCase();
  if (voiceKey) {
    const candidates = listDirNames(modelsDir)
      .sort()
      .filter(name => name.toLowerCase().includes(voiceKey));
    if (candidates.length) return { modelName: candidates[0], directory: safeModelDir(candidates[0]) };
  }
  return { modelName: DEFAULT_TTS_MODEL, directory: safeModelDir(DEFAULT_TTS_MODEL) };
};

const resolvePiperFiles = (directory, modelName) => {
  const onnxFiles = listFileNames(directory)
    .filter(name => name.endsWith('.onnx'))
    .sort();
  if (!onnxFiles.length) fail(`piper onnx model not found in model ${modelName}`, 'model_missing', 404);
  const preferInt8 = modelName.toLowerCase().includes('int8');
  const int8 = onnxFiles.filter(isInt8Onnx);
  const regular = onnxFiles.filter(name => !isInt8Onnx(name));
  const candidates = preferInt8 && int8.length ? int8 : regular.length ? regular : onnxFiles;
  const onnxName = candidates.slice().sort()[0];
  const onnx = path.join(directory, onnxName);
  const tokens = path.join(directory, 'tokens.txt');
  if (!isFile(tokens)) fail(`piper tokens.txt not found in model ${modelName}`, 'model_missing', 404);
  const configPath = `${onnx}.json`;
  let espeakVoice = 'ru';
  if (isFile(configPath)) {
    try {
      const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (config && isRecord(config.espeak) && typeof config.espeak.voice === 'string' && config.espeak.voice.trim()) {
        espeakVoice = config.espeak.voice.trim();
      }
    } catch {
      // Fall back to the default Russian espeak voice.
    }
  }
  return { onnx, tokens, espeakVoice };
};

const loadTts = (model, voice) => {
  const resolved = resolveTtsModelDir(model, voice);
  const files = resolvePiperFiles(resolved.directory, resolved.modelName);
  const cached = ttsCache.get(files.onnx);
  if (cached) return cached;
  const runtime = requireSherpa();
  let tts;
  try {
    tts = new runtime.OfflineTts({
      model: {
        vits: {
          model: files.onnx,
          tokens: files.tokens,
        },
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
      maxNumSentences: 1,
    });
  } catch (error) {
    fail(`piper TTS model failed to load: ${errorMessage(error)}`, 'model_load_failed', 500);
  }
  const sampleRate = Number(tts.sampleRate) || 22050;
  const entry = { tts, sampleRate, espeakVoice: files.espeakVoice, modelName: resolved.modelName };
  ttsCache.set(files.onnx, entry);
  return entry;
};

const piperMainPackageDir = () =>
  path.join(componentsDir, 'piper-phonemize', PIPER_PHONEMIZE_VERSION, 'node_modules', 'piper-phonemize-node');

const loadPhonemizer = () => {
  const directory = piperMainPackageDir();
  const cached = phonemizerCache.get(directory);
  if (cached) return cached;
  if (!isFile(path.join(directory, 'package.json'))) {
    fail('piper-phonemize component is not installed', 'component_missing', 503);
  }
  let phonemizer;
  try {
    phonemizer = require(directory);
  } catch (error) {
    fail(`piper-phonemize failed to load: ${errorMessage(error)}`, 'component_missing', 503);
  }
  if (!phonemizer || typeof phonemizer.phonemize !== 'function') {
    fail('piper-phonemize package does not expose phonemize()', 'component_missing', 503);
  }
  phonemizerCache.set(directory, phonemizer);
  return phonemizer;
};

const synthesizePiper = (text, model, voice, speed) => {
  const loaded = loadTts(model, voice);
  const phonemizer = loadPhonemizer();
  let rawPhonemes;
  try {
    rawPhonemes = phonemizer.phonemize(text, loaded.espeakVoice);
  } catch (error) {
    fail(`piper phonemize failed: ${errorMessage(error)}`, 'synthesis_failed', 500);
  }
  const phonemeCodepoints = Array.isArray(rawPhonemes)
    ? rawPhonemes
      .filter(item => Array.isArray(item) && item.length > 0)
      .map(item => Array.from(item, value => Number(value)))
      .filter(item => item.length > 0)
    : [];
  if (!phonemeCodepoints.length) {
    return { pcm: Buffer.alloc(0), sampleRate: loaded.sampleRate };
  }
  const rawSpeed = Number(speed);
  const clampedSpeed = Math.min(2, Math.max(0.5, Number.isFinite(rawSpeed) ? rawSpeed : 1));
  const runtime = requireSherpa();
  let generated;
  try {
    const generationConfig = new runtime.GenerationConfig({
      phonemeCodepoints,
      sid: 0,
      speed: clampedSpeed,
      silenceScale: 0.2,
    });
    generated = loaded.tts.generate({ text: '', generationConfig });
  } catch (error) {
    fail(`piper synthesis failed: ${errorMessage(error)}`, 'synthesis_failed', 500);
  }
  const samples = generated && generated.samples;
  let pcm = Buffer.alloc(0);
  if (samples && typeof samples.length === 'number' && samples.length > 0) {
    if (samples instanceof Float32Array) {
      pcm = Buffer.alloc(samples.length * 2);
      for (let index = 0; index < samples.length; index += 1) {
        const value = Math.max(-1, Math.min(1, samples[index]));
        const sample = Math.round(value < 0 ? value * 32768 : value * 32767);
        pcm.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), index * 2);
      }
    } else {
      pcm = Buffer.alloc(samples.length * 2);
      for (let index = 0; index < samples.length; index += 1) {
        const value = Math.max(-32768, Math.min(32767, Math.round(Number(samples[index]) || 0)));
        pcm.writeInt16LE(value, index * 2);
      }
    }
  }
  const sampleRate = Number(generated && generated.sampleRate) || loaded.sampleRate || 22050;
  return { pcm, sampleRate };
};

const synthesize = async payload => {
  if (!isRecord(payload)) fail('synthesize payload must be an object', 'invalid_request', 400);
  const rawText = typeof payload.text === 'string' ? payload.text.trim() : '';
  if (!rawText) fail('text is required', 'invalid_request', 400);
  const model = typeof payload.model === 'string' ? payload.model : '';
  const voice = typeof payload.voice === 'string' ? payload.voice : '';
  const speed = Number(payload.speed);
  if (!Number.isFinite(speed) || speed <= 0 || speed > 4) {
    fail('speed is out of range', 'invalid_request', 400);
  }
  if (isGigaEdgeRequest(model, voice)) {
    return synthesizeGigaEdge(rawText, voice, speed);
  }
  return synthesizePiper(rawText, model, voice, speed);
};

const isAsrModelDir = directory => {
  if (!isDirectory(directory)) return false;
  const files = listFileNames(directory);
  const lower = files.map(name => name.toLowerCase());
  const hasJoiner = files.some(name => name.startsWith('joiner') && name.endsWith('.onnx'));
  const hasWhisper = files.some(name => name.includes('encoder') && name.endsWith('.onnx'))
    && files.some(name => name.includes('decoder') && name.endsWith('.onnx'))
    && files.some(name => name.includes('tokens') && name.endsWith('.txt'));
  if (hasWhisper && !hasJoiner) return true;
  if (!lower.includes('tokens.txt')) return false;
  for (const prefix of ['encoder', 'decoder', 'joiner']) {
    if (!files.some(name => name.startsWith(prefix) && name.endsWith('.onnx'))) return false;
  }
  return true;
};

// Must match nativeLibraryName() in piperPhonemize.ts (duplicated because this worker is plain CJS).
const nativeLibraryName = () => {
  if (process.platform === 'darwin') return 'libpiper_phonemize_core.dylib';
  if (process.platform === 'win32') return 'piper_phonemize_core.dll';
  return 'libpiper_phonemize_core.so';
};

// Must match the installation validation in piperPhonemize.ts (duplicated because this worker is plain CJS).
const piperComponentInstalled = () => {
  const suffix = process.platform === 'win32' ? `win-${process.arch}` : `${process.platform}-${process.arch}`;
  const root = path.join(componentsDir, 'piper-phonemize', PIPER_PHONEMIZE_VERSION, 'node_modules');
  const main = path.join(root, 'piper-phonemize-node');
  const platform = path.join(root, `piper-phonemize-${suffix}`);
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(main, 'package.json'), 'utf8'));
    if (manifest.version !== PIPER_PHONEMIZE_VERSION) return false;
    if (!isFile(path.join(main, 'piper-phonemize.js'))) return false;
    if (!isFile(path.join(main, 'addon.js'))) return false;
    if (!isDirectory(path.join(main, 'espeak-ng-data'))) return false;
    if (!isDirectory(platform)) return false;
    if (!listFileNames(platform).some(name => name.endsWith('.node'))) return false;
    return isFile(path.join(platform, nativeLibraryName()));
  } catch {
    return false;
  }
};

const isPiperModelDir = directory => {
  if (!isDirectory(directory) || isAsrModelDir(directory)) return false;
  const files = listFileNames(directory);
  if (!files.includes('tokens.txt')) return false;
  return files.some(name => name.endsWith('.onnx') && files.includes(`${name}.json`));
};

const health = payload => {
  const kind = isRecord(payload) && typeof payload.kind === 'string' ? payload.kind : '';
  const model = isRecord(payload) && typeof payload.model === 'string' ? payload.model.trim() : '';
  const voice = isRecord(payload) && typeof payload.voice === 'string' ? payload.voice.trim() : '';
  const platformKey = process.platform === 'win32' ? `win-${process.arch}` : `${process.platform}-${process.arch}`;
  const piperComponent = piperComponentInstalled();
  const gigaModelDir = path.join(keshaCache, 'models', GIGAEDGE_MODEL);
  const gigaedge = process.platform === 'linux'
    && process.arch === 'x64'
    && isExecutableFile(keshaEngine)
    && isDirectory(gigaModelDir);
  const dirs = isDirectory(modelsDir) ? listDirNames(modelsDir).sort() : [];
  const piperModels = dirs.filter(name => isPiperModelDir(path.join(modelsDir, name)));
  const asrModels = dirs.filter(name => isAsrModelDir(path.join(modelsDir, name)));
  let modelInstalled;
  if (kind === 'asr') {
    if (model) modelInstalled = asrModels.includes(model);
  } else if (kind === 'tts') {
    if (model) {
      if (model.toLowerCase().startsWith('gigaedge')) {
        modelInstalled = gigaedge;
      } else {
        modelInstalled = piperModels.includes(model);
      }
    } else if (voice) {
      const voiceKey = voice.toLowerCase();
      modelInstalled = piperModels.some(name => name.toLowerCase().includes(voiceKey));
    }
  }
  const result = {
    ok: true,
    sherpa: Boolean(sherpa),
    piperComponent,
    platform: platformKey,
    gigaedge,
    modelsDir,
    piperModels,
    asrModels,
    ...(modelInstalled !== undefined ? { modelInstalled } : {}),
  };
  if (!sherpa) {
    result.message = `sherpa-onnx runtime is not available: ${sherpaLoadError || 'module failed to load'}`;
  }
  return result;
};

const serializeError = error => {
  const payload = {
    message: errorMessage(error),
  };
  if (error && typeof error.code === 'string') payload.code = error.code;
  if (error && typeof error.status === 'number') payload.status = error.status;
  return payload;
};

if (parentPort) {
  parentPort.on('message', message => {
    const id = message && message.id;
    const type = message && message.type;
    const payload = message && message.payload;
    const reply = response => {
      if (id === undefined) return;
      try {
        parentPort.postMessage({ id, ...response });
      } catch (error) {
        parentPort.postMessage({
          id,
          ok: false,
          error: { message: `Failed to serialize worker response: ${errorMessage(error)}`, code: 'worker_response_failed' },
        });
      }
    };
    void (async () => {
      try {
        let result;
        if (type === 'transcribe') result = transcribe(payload);
        else if (type === 'synthesize') result = await synthesize(payload);
        else if (type === 'health') result = health(payload);
        else fail(`unsupported worker request: ${String(type)}`, 'unsupported', 400);

        if (result && Buffer.isBuffer(result.pcm)) {
          const pcm = new Uint8Array(result.pcm.length);
          pcm.set(result.pcm);
          parentPort.postMessage(
            { id, ok: true, result: { ...result, pcm } },
            [pcm.buffer],
          );
          return;
        }
        reply({ ok: true, result });
      } catch (error) {
        reply({ ok: false, error: serializeError(error) });
      }
    })();
  });
}
