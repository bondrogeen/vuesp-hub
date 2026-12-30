import { changeTheme as applyTheme, jsonParse, jsonString } from 'vuesp-components/helpers';
import { clearSession } from './auth.ts';
import { translate } from '@/i18n/index.ts';

export const localGet = (name: string, isJSON = false) => {
  const value = typeof localStorage === 'undefined' ? null : localStorage.getItem(name);
  return isJSON ? jsonParse(value) : value;
};

export const localSet = (name: string, data: unknown) => {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(name, typeof data === 'string' ? data : jsonString(data));
};

export const changeTheme = (value: string) => {
  applyTheme(value);
};

const apiErrorKeys: Record<string, string> = {
  'A device at this IP address is already registered': 'errors.deviceAlreadyRegistered',
  'Device not found': 'errors.deviceNotFound',
  'Name must contain 1 to 64 characters': 'errors.deviceNameLength',
  'Current password is invalid': 'auth.currentPasswordInvalid',
};

const basePath = '/api/v1';
const headers = { 'Content-Type': 'application/json;charset=utf-8' };

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code?: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    if (code !== undefined) this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export interface IParsedApiError {
  message?: string;
  code?: string;
  details?: Record<string, unknown>;
}

export const parseApiErrorBody = (body: unknown): IParsedApiError => {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return {};
  const record = body as Record<string, unknown>;
  let message: string | undefined;
  if (typeof record.error === 'string') {
    message = record.error;
  } else if (typeof record.error === 'object' && record.error !== null) {
    const nested = record.error as { message?: unknown };
    if (typeof nested.message === 'string') message = nested.message;
  }
  const code = typeof record.code === 'string' ? record.code : undefined;
  const details: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (key === 'error' || key === 'code') continue;
    details[key] = value;
  }
  return {
    ...(message !== undefined ? { message } : {}),
    ...(code !== undefined ? { code } : {}),
    ...(Object.keys(details).length > 0 ? { details } : {}),
  };
};

export const translateApiErrorMessage = (message: string): string => {
  const knownKey = apiErrorKeys[message];
  return knownKey ? translate(knownKey) : message;
};

export const apiFetch = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const requestHeaders = new Headers(headers);
  new Headers(init?.headers).forEach((value, key) => requestHeaders.set(key, value));

  const response = await fetch(`${basePath}${path}`, {
    ...init,
    headers: requestHeaders,
    credentials: 'same-origin',
  });
  if (response.status === 401 && path !== '/auth/login') {
    clearSession();
    if (typeof window !== 'undefined' && window.location.pathname !== '/auth/login/') {
      window.location.assign('/auth/login/');
    }
  }

  const errorBody: unknown = response.ok
    ? null
    : await response.clone().json().catch(() => null);

  if (response.status === 403) {
    const code = typeof errorBody === 'object' && errorBody !== null
      ? (errorBody as { code?: unknown }).code
      : undefined;
    if (code === 'PASSWORD_CHANGE_REQUIRED' && typeof window !== 'undefined' && window.location.pathname !== '/auth/change-password/') {
      window.location.assign('/auth/change-password/');
    }
  }
  if (!response.ok) {
    const parsed = parseApiErrorBody(errorBody);
    const message = parsed.message
      ? translateApiErrorMessage(parsed.message)
      : response.statusText || translate('errors.requestFailed', { status: response.status });
    throw new ApiError(
      message,
      response.status,
      parsed.code,
      parsed.details,
    );
  }
  if (response.status === 204 || response.status === 205) {
    return undefined as T;
  }
  return (await response.json()) as T;
};

export const api = {
  get: <T = unknown>(path: string, init?: RequestInit) => apiFetch<T>(path, { method: 'GET', headers, ...init }),
  post: <T = unknown>(path: string, init?: RequestInit) => apiFetch<T>(path, { method: 'POST', headers, ...init }),
  delete: <T = unknown>(path: string, init?: RequestInit) => apiFetch<T>(path, { method: 'DELETE', headers, ...init }),
  put: <T = unknown>(path: string, init?: RequestInit) => apiFetch<T>(path, { method: 'PUT', headers, ...init }),
  patch: <T = unknown>(path: string, init?: RequestInit) => apiFetch<T>(path, { method: 'PATCH', headers, ...init }),
};

export const debounce = <T extends (...args: never[]) => unknown>(fn: T, ms = 300) => {
  let timeoutId: ReturnType<typeof setTimeout>;
  return function (this: unknown, ...args: Parameters<T>) {
    clearTimeout(timeoutId);
    timeoutId = setTimeout(() => fn.apply(this, args), ms);
  };
};

export const detectBrowser = () => {
  const userAgent = navigator.userAgent.toLowerCase();

  if (userAgent.includes('firefox')) {
    return 'Firefox';
  } else if (userAgent.includes('chrome')) {
    return 'Chrome';
  } else if (userAgent.includes('safari')) {
    return 'Safari';
  } else if (userAgent.includes('opera') || userAgent.includes('opr')) {
    return 'Opera';
  } else if (userAgent.includes('msie') || userAgent.includes('trident')) {
    return 'Internet Explorer';
  } else {
    return 'Unknown';
  }
};
