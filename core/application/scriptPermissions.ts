export interface IScriptEntityPermissions {
  read: boolean;
  write: boolean;
}

export interface IScriptHistoryPermissions {
  read: boolean;
}

export interface IScriptVarsPermissions {
  read: boolean;
  write: boolean;
}

export interface IScriptFilesPermissions {
  read: boolean;
  write: boolean;
  quotaMb: number;
}

export interface IScriptHttpPermissions {
  enabled: boolean;
  allow: string[];
  methods: string[];
}

export interface IScriptCallPermissions {
  call: boolean;
  allow: string[];
}

export interface IScriptPermissions {
  entities: IScriptEntityPermissions;
  history: IScriptHistoryPermissions;
  vars: IScriptVarsPermissions;
  files: IScriptFilesPermissions;
  http: IScriptHttpPermissions;
  scripts: IScriptCallPermissions;
}

const DEFAULT_QUOTA_MB = 5;
const MAX_QUOTA_MB = 64;
const DEFAULT_HTTP_METHODS = ['GET', 'POST'];
const HTTP_METHOD_PATTERN = /^[A-Z]+$/;

export const createDefaultScriptPermissions = (): IScriptPermissions => ({
  entities: { read: true, write: false },
  history: { read: true },
  vars: { read: true, write: false },
  files: { read: false, write: false, quotaMb: DEFAULT_QUOTA_MB },
  http: { enabled: false, allow: [], methods: [...DEFAULT_HTTP_METHODS] },
  scripts: { call: false, allow: [] },
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const readBoolean = (value: unknown, fallback: boolean, path: string): boolean => {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw new TypeError(`${path} must be a boolean`);
  return value;
};

const readStringArray = (value: unknown, fallback: string[], path: string): string[] => {
  if (value === undefined) return [...fallback];
  if (!Array.isArray(value)) throw new TypeError(`${path} must be an array of strings`);
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') throw new TypeError(`${path} must be an array of strings`);
    const normalized = item.trim();
    if (normalized && !result.includes(normalized)) result.push(normalized);
  }
  return result;
};

const normalizeHttpAllow = (value: unknown): string[] => {
  const entries = readStringArray(value, [], 'permissions.http.allow');
  const result: string[] = [];
  for (const entry of entries) {
    const normalized = entry.toLowerCase();
    // Host or wildcard pattern with an optional port; no scheme, path or credentials.
    if (!/^[a-z0-9*.:[\]_-]+$/.test(normalized) || normalized.includes('://')) {
      throw new TypeError(`permissions.http.allow contains an invalid host: ${entry}`);
    }
    if (!result.includes(normalized)) result.push(normalized);
  }
  return result;
};

const normalizeHttpMethods = (value: unknown): string[] => {
  const entries = readStringArray(value, DEFAULT_HTTP_METHODS, 'permissions.http.methods');
  const result: string[] = [];
  for (const entry of entries) {
    const method = entry.toUpperCase();
    if (!HTTP_METHOD_PATTERN.test(method)) {
      throw new TypeError(`permissions.http.methods contains an invalid method: ${entry}`);
    }
    if (!result.includes(method)) result.push(method);
  }
  return result;
};

const normalizeScriptAllow = (value: unknown): string[] => {
  const entries = readStringArray(value, [], 'permissions.scripts.allow');
  return entries;
};

/** Normalize saved or incoming permissions; missing fields keep read-only defaults. */
export const normalizePermissions = (value: unknown): IScriptPermissions => {
  const defaults = createDefaultScriptPermissions();
  if (value === undefined || value === null) return defaults;
  if (!isRecord(value)) throw new TypeError('Script permissions must be an object');

  const entities = value.entities;
  if (entities !== undefined && !isRecord(entities)) throw new TypeError('permissions.entities must be an object');
  const entityInput = isRecord(entities) ? entities : {};

  const history = value.history;
  if (history !== undefined && !isRecord(history)) throw new TypeError('permissions.history must be an object');
  const historyInput = isRecord(history) ? history : {};

  const vars = value.vars;
  if (vars !== undefined && !isRecord(vars)) throw new TypeError('permissions.vars must be an object');
  const varsInput = isRecord(vars) ? vars : {};

  const files = value.files;
  if (files !== undefined && !isRecord(files)) throw new TypeError('permissions.files must be an object');
  const filesInput = isRecord(files) ? files : {};
  let quotaMb = defaults.files.quotaMb;
  if (filesInput.quotaMb !== undefined) {
    if (typeof filesInput.quotaMb !== 'number' || !Number.isFinite(filesInput.quotaMb)) {
      throw new TypeError('permissions.files.quotaMb must be a finite number');
    }
    quotaMb = Math.min(Math.max(filesInput.quotaMb, 0), MAX_QUOTA_MB);
  }

  const http = value.http;
  if (http !== undefined && !isRecord(http)) throw new TypeError('permissions.http must be an object');
  const httpInput = isRecord(http) ? http : {};

  const scripts = value.scripts;
  if (scripts !== undefined && !isRecord(scripts)) throw new TypeError('permissions.scripts must be an object');
  const scriptsInput = isRecord(scripts) ? scripts : {};

  return {
    entities: {
      read: readBoolean(entityInput.read, defaults.entities.read, 'permissions.entities.read'),
      write: readBoolean(entityInput.write, defaults.entities.write, 'permissions.entities.write'),
    },
    history: {
      read: readBoolean(historyInput.read, defaults.history.read, 'permissions.history.read'),
    },
    vars: {
      read: readBoolean(varsInput.read, defaults.vars.read, 'permissions.vars.read'),
      write: readBoolean(varsInput.write, defaults.vars.write, 'permissions.vars.write'),
    },
    files: {
      read: readBoolean(filesInput.read, defaults.files.read, 'permissions.files.read'),
      write: readBoolean(filesInput.write, defaults.files.write, 'permissions.files.write'),
      quotaMb,
    },
    http: {
      enabled: readBoolean(httpInput.enabled, defaults.http.enabled, 'permissions.http.enabled'),
      allow: normalizeHttpAllow(httpInput.allow),
      methods: normalizeHttpMethods(httpInput.methods),
    },
    scripts: {
      call: readBoolean(scriptsInput.call, defaults.scripts.call, 'permissions.scripts.call'),
      allow: normalizeScriptAllow(scriptsInput.allow),
    },
  };
};

interface IHostPattern {
  raw: string;
  host: string;
  wildcard: boolean;
  port?: string;
}

const parseHostPattern = (raw: string): IHostPattern => {
  let host = raw;
  let port: string | undefined;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end > 0) {
      host = raw.slice(0, end + 1);
      const rest = raw.slice(end + 1);
      if (rest.startsWith(':')) port = rest.slice(1);
    }
  } else {
    const first = raw.indexOf(':');
    if (first > 0 && first === raw.lastIndexOf(':')) {
      host = raw.slice(0, first);
      port = raw.slice(first + 1);
    }
  }
  const wildcard = host.startsWith('*.');
  return {
    raw,
    host: (wildcard ? host.slice(2) : host).toLowerCase(),
    wildcard,
    ...(port ? { port } : {}),
  };
};

const effectivePort = (url: URL): string => url.port || (url.protocol === 'https:' ? '443' : '80');

/** Match a URL against an allow-list of exact hosts, `*.domain` patterns and optional ports. */
export const isHostAllowed = (url: URL, allow: string[]): boolean => {
  const hostname = url.hostname.toLowerCase();
  const port = effectivePort(url);
  for (const entry of allow) {
    const pattern = parseHostPattern(entry);
    if (pattern.port && pattern.port !== port) continue;
    if (pattern.wildcard) {
      if (hostname.endsWith(`.${pattern.host}`) && hostname.length > pattern.host.length + 1) return true;
    } else if (hostname === pattern.host) {
      return true;
    }
  }
  return false;
};

const hostPatternCovers = (container: IHostPattern, candidate: IHostPattern): boolean => {
  if (container.port && container.port !== candidate.port) return false;
  if (!container.wildcard) return !candidate.wildcard && container.host === candidate.host;
  if (!candidate.wildcard) {
    return candidate.host.endsWith(`.${container.host}`) && candidate.host.length > container.host.length + 1;
  }
  return candidate.host === container.host || candidate.host.endsWith(`.${container.host}`);
};

const intersectHttpAllow = (left: string[], right: string[]): string[] => {
  if (!left.length || !right.length) return [];
  const leftPatterns = left.map(parseHostPattern);
  const rightPatterns = right.map(parseHostPattern);
  const result: string[] = [];
  for (const pattern of leftPatterns) {
    if (rightPatterns.some(candidate => hostPatternCovers(candidate, pattern)) && !result.includes(pattern.raw)) {
      result.push(pattern.raw);
    }
  }
  for (const pattern of rightPatterns) {
    if (leftPatterns.some(candidate => hostPatternCovers(candidate, pattern)) && !result.includes(pattern.raw)) {
      result.push(pattern.raw);
    }
  }
  return result;
};

const intersectStrings = (left: string[], right: string[]): string[] =>
  left.filter(item => right.includes(item));

const intersectScriptAllow = (left: string[], right: string[]): string[] => {
  if (left.includes('*')) return right.includes('*') ? ['*'] : [...right];
  if (right.includes('*')) return [...left];
  return intersectStrings(left, right);
};

/** Effective permissions for a nested script call: every capability requires both parties. */
export const intersectPermissions = (
  caller: IScriptPermissions,
  target: IScriptPermissions,
): IScriptPermissions => ({
  entities: {
    read: caller.entities.read && target.entities.read,
    write: caller.entities.write && target.entities.write,
  },
  history: {
    read: caller.history.read && target.history.read,
  },
  vars: {
    read: caller.vars.read && target.vars.read,
    write: caller.vars.write && target.vars.write,
  },
  files: {
    read: caller.files.read && target.files.read,
    write: caller.files.write && target.files.write,
    quotaMb: Math.min(caller.files.quotaMb, target.files.quotaMb),
  },
  http: {
    enabled: caller.http.enabled && target.http.enabled,
    allow: intersectHttpAllow(caller.http.allow, target.http.allow),
    methods: intersectStrings(caller.http.methods, target.http.methods),
  },
  scripts: {
    call: caller.scripts.call && target.scripts.call,
    allow: intersectScriptAllow(caller.scripts.allow, target.scripts.allow),
  },
});
