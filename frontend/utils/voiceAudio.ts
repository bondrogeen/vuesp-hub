export const VOICE_INPUT_SAMPLE_RATE = 16_000;

export interface IWavPcmResult {
  pcmBase64: string;
  sampleRate: number;
}

const WAV_FALLBACK_HEADER_SIZE = 44;
const WAV_FALLBACK_SAMPLE_RATE = 16_000;

const readAscii = (view: DataView, offset: number, length: number): string => {
  let result = '';
  for (let index = 0; index < length; index += 1) {
    result += String.fromCharCode(view.getUint8(offset + index));
  }
  return result;
};

export const wavBlobToPcmBase64 = async (blob: Blob): Promise<IWavPcmResult> => {
  const buffer = await blob.arrayBuffer();
  const view = new DataView(buffer);
  if (buffer.byteLength < WAV_FALLBACK_HEADER_SIZE) {
    throw new Error('Invalid WAV file');
  }
  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    throw new Error('Invalid WAV file');
  }

  let sampleRate = 0;
  let dataStart = -1;
  let dataSize = 0;
  let offset = 12;
  while (offset + 8 <= buffer.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);
    if (chunkId === 'fmt ' && offset + 16 <= buffer.byteLength) {
      sampleRate = view.getUint32(offset + 12, true);
    }
    if (chunkId === 'data') {
      dataStart = offset + 8;
      dataSize = Math.min(chunkSize, buffer.byteLength - dataStart);
      break;
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataStart < 0) {
    dataStart = WAV_FALLBACK_HEADER_SIZE;
    dataSize = buffer.byteLength - WAV_FALLBACK_HEADER_SIZE;
    if (!sampleRate) sampleRate = view.getUint32(24, true);
  }
  if (dataStart < 0 || dataStart > buffer.byteLength || dataSize < 0) {
    throw new Error('Invalid WAV data chunk');
  }
  if (dataSize % 2 !== 0) {
    throw new Error('Invalid PCM data length');
  }
  if (!sampleRate || sampleRate <= 0) {
    sampleRate = WAV_FALLBACK_SAMPLE_RATE;
  }

  const pcm = new Uint8Array(buffer, dataStart, dataSize);
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < pcm.length; index += chunkSize) {
    binary += String.fromCharCode(...pcm.subarray(index, index + chunkSize));
  }
  return {
    pcmBase64: btoa(binary),
    sampleRate,
  };
};

export const resampleTo16k = (input: Float32Array, inputRate: number): Float32Array => {
  if (inputRate === VOICE_INPUT_SAMPLE_RATE) return input;
  const ratio = inputRate / VOICE_INPUT_SAMPLE_RATE;
  const length = Math.floor(input.length / ratio);
  if (length <= 0) return new Float32Array(0);
  const output = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const position = index * ratio;
    const low = Math.floor(position);
    const fraction = position - low;
    const first = input[low] ?? 0;
    const second = input[Math.min(low + 1, input.length - 1)] ?? first;
    output[index] = first + (second - first) * fraction;
  }
  return output;
};

export const concatFloat32 = (chunks: Float32Array[]): Float32Array => {
  const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const output = new Float32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
};

export const encodePcm16Base64 = (samples: Float32Array): string => {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0));
    view.setInt16(index * 2, Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff), true);
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
};
