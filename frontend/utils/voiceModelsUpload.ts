import { clearSession } from '@/utils/auth.ts';
import {
  ApiError,
  parseApiErrorBody,
  translateApiErrorMessage,
} from '@/utils/helpers.ts';
import { translate } from '@/i18n/index.ts';
import { buildUploadQuery } from '@/utils/voiceModels.ts';
import type {
  IVoiceModelUploadMeta,
  IVoiceModelUploadProgress,
  IVoiceModelUploadResponse,
} from '@/types/voiceModels.ts';

const API_BASE = '/api/v1';

export const uploadVoiceModelFile = (
  file: File,
  meta: IVoiceModelUploadMeta,
  onProgress?: (progress: IVoiceModelUploadProgress) => void,
): Promise<IVoiceModelUploadResponse> => new Promise((resolve, reject) => {
  const xhr = new XMLHttpRequest();
  xhr.open('POST', `${API_BASE}/voice/models/upload?${buildUploadQuery({ ...meta, filename: meta.filename || file.name })}`);
  xhr.withCredentials = true;
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');

  xhr.upload.onprogress = (event: ProgressEvent): void => {
    const total = event.lengthComputable && event.total > 0 ? event.total : undefined;
    onProgress?.({
      loaded: event.loaded,
      ...(total !== undefined ? { total, percent: (event.loaded / total) * 100 } : {}),
    });
  };

  xhr.onload = (): void => {
    if (xhr.status === 401) {
      clearSession();
      if (typeof window !== 'undefined' && window.location.pathname !== '/auth/login/') {
        window.location.assign('/auth/login/');
      }
    }
    let body: unknown = null;
    if (xhr.responseText) {
      try {
        body = JSON.parse(xhr.responseText) as unknown;
      } catch {
        body = null;
      }
    }
    if (xhr.status >= 200 && xhr.status < 300) {
      if (typeof body === 'object' && body !== null) {
        resolve(body as IVoiceModelUploadResponse);
      } else {
        reject(new ApiError(translate('errors.requestFailed', { status: xhr.status }), xhr.status));
      }
      return;
    }
    const parsed = parseApiErrorBody(body);
    const message = parsed.message
      ? translateApiErrorMessage(parsed.message)
      : xhr.statusText || translate('errors.requestFailed', { status: xhr.status });
    reject(new ApiError(message, xhr.status, parsed.code, parsed.details));
  };

  xhr.onerror = (): void => {
    reject(new ApiError(translate('voice.pages.models.errors.network'), 0));
  };

  xhr.onabort = (): void => {
    reject(new ApiError(translate('voice.pages.models.errors.uploadAborted'), 0));
  };

  xhr.send(file);
});
