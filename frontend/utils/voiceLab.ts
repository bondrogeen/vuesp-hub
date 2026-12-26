import { isRecordValue } from '@root/shared/device.ts';
import { clearSession } from '@/utils/auth.ts';
import { translate } from '@/i18n/index.ts';
import type { IVoiceLabAudioResult, IVoiceLabTtsRequest } from '@/types/voice.ts';

const readErrorBody = async (response: Response): Promise<string> => {
  try {
    const body: unknown = await response.json();
    if (isRecordValue(body) && typeof body.error === 'string' && body.error.trim()) {
      return body.error.trim();
    }
  } catch {
    // The response may not contain JSON.
  }
  return '';
};

export const requestVoiceLabTts = async (payload: IVoiceLabTtsRequest): Promise<IVoiceLabAudioResult> => {
  const response = await fetch('/api/v1/voice/lab/tts', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  if (response.status === 401) {
    clearSession();
    if (typeof window !== 'undefined' && window.location.pathname !== '/auth/login/') {
      window.location.assign('/auth/login/');
    }
  }
  if (!response.ok) {
    const message = await readErrorBody(response);
    throw new Error(message || translate('errors.requestFailed', { status: response.status }));
  }
  const blob = await response.blob();
  const headerRate = Number(response.headers.get('X-Sample-Rate'));
  return {
    blob,
    sampleRate: Number.isFinite(headerRate) && headerRate > 0 ? headerRate : 0,
    bytes: blob.size,
  };
};
