const CHUNK_ERROR_PATTERNS = [
  /failed to fetch dynamically imported module/i,
  /importing a module script failed/i,
  /error loading dynamically imported module/i,
  /loading chunk/i,
  /chunkloaderror/i,
  /expected a javascript-or-wasm module script/i,
  /mime type/i,
  /unable to preload css/i,
];

const collectErrorText = (value: unknown, depth = 0): string => {
  if (depth > 4 || value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (value instanceof Error) {
    return [
      value.name,
      value.message,
      collectErrorText((value as Error & { cause?: unknown }).cause, depth + 1),
    ].filter(Boolean).join(' ');
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return ['message', 'name', 'reason', 'payload']
      .map(key => collectErrorText(record[key], depth + 1))
      .filter(Boolean)
      .join(' ');
  }
  return String(value);
};

export const isChunkLoadError = (value: unknown): boolean => {
  const text = collectErrorText(value);
  return Boolean(text) && CHUNK_ERROR_PATTERNS.some(pattern => pattern.test(text));
};
