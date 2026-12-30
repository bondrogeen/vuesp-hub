export interface IVoiceTranscriptInsertion {
  value: string;
  caretPosition: number;
}

export const insertVoiceTranscript = (
  current: string,
  transcript: string,
  selectionStart?: number | null,
  selectionEnd?: number | null,
): IVoiceTranscriptInsertion => {
  const text = transcript.trim();
  if (!text) return { value: current, caretPosition: current.length };

  const hasSelection = typeof selectionStart === 'number'
    && typeof selectionEnd === 'number'
    && selectionStart >= 0
    && selectionEnd >= 0
    && selectionStart <= current.length
    && selectionEnd <= current.length;
  const start = hasSelection ? Math.min(selectionStart, selectionEnd) : current.length;
  const end = hasSelection ? Math.max(selectionStart, selectionEnd) : current.length;
  const before = current.slice(0, start);
  const after = current.slice(end);
  const leadingSpace = before.length > 0 && !/\s$/.test(before) ? ' ' : '';
  const trailingSpace = after.length > 0 && !/^\s/.test(after) ? ' ' : '';
  const inserted = `${leadingSpace}${text}${trailingSpace}`;
  return {
    value: `${before}${inserted}${after}`,
    caretPosition: before.length + inserted.length,
  };
};
