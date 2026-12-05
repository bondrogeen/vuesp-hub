export interface IDeviceHttpTarget {
  origin: string;
  username?: string;
  password?: string;
}

export interface IDeviceHttpRequest {
  method: string;
  path: string;
  query?: string;
  body?: unknown;
  contentType?: string;
}

export interface IDeviceHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

type TFetch = typeof globalThis.fetch;

const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const FORWARDED_RESPONSE_HEADERS = ['content-type', 'content-disposition', 'cache-control', 'etag', 'last-modified'];
const TIMEOUT_MS = 15_000;

const normalizePath = (value: string): string => {
  if (!value.startsWith('/')) throw new TypeError('Device HTTP path must start with /');
  const segments = value.split('/');
  if (segments.some(segment => segment === '..' || segment === '.')) {
    throw new TypeError('Device HTTP path must not contain relative segments');
  }
  return value;
};

const basicAuth = (username: string, password: string): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

/**
 * Proxies an HTTP request to a registered device using its stored credentials.
 * The device address is taken from the registry, never from the request.
 */
export const proxyDeviceHttp = async (
  target: IDeviceHttpTarget,
  request: IDeviceHttpRequest,
  fetchImpl: TFetch = globalThis.fetch,
): Promise<IDeviceHttpResponse> => {
  const method = request.method.toUpperCase();
  if (!ALLOWED_METHODS.has(method)) throw new TypeError(`Unsupported device HTTP method: ${method}`);

  const path = normalizePath(request.path);
  const query = request.query ? `?${request.query}` : '';
  const url = `${target.origin.replace(/\/+$/, '')}${path}${query}`;
  const headers: Record<string, string> = {};

  if (target.username || target.password) {
    headers.Authorization = basicAuth(target.username ?? '', target.password ?? '');
  }
  if (request.contentType) headers['Content-Type'] = request.contentType;

  const hasBody = !['GET', 'HEAD'].includes(method) && request.body !== undefined;
  const body = Buffer.isBuffer(request.body)
    ? request.body
    : typeof request.body === 'string'
      ? request.body
      : JSON.stringify(request.body);
  const response = await fetchImpl(url, {
    method,
    headers,
    ...(hasBody ? { body: body as BodyInit } : {}),
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  const responseHeaders: Record<string, string> = {};
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = response.headers.get(name);
    if (value) responseHeaders[name] = value;
  }

  return {
    status: response.status,
    headers: responseHeaders,
    body: Buffer.from(await response.arrayBuffer()),
  };
};
