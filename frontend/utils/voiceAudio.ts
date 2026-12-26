export const VOICE_INPUT_SAMPLE_RATE = 16_000;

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
