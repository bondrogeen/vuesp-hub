export interface IScriptPermissions {
  entities: { read: boolean; write: boolean };
  history: { read: boolean };
  vars: { read: boolean; write: boolean };
  files: { read: boolean; write: boolean; quotaMb: number };
  http: { enabled: boolean; allow: string[]; methods: string[] };
  scripts: { call: boolean; allow: string[] };
}

export interface IScriptRecord {
  id: number;
  name: string;
  code: string;
  timeoutMs: number;
  memoryMb: number;
  enabled: boolean;
  permissions: IScriptPermissions;
}

export interface IScriptRunLog {
  level: string;
  message: string;
}

export interface IScriptRunError {
  message: string;
  kind: string;
}

export interface IScriptRunResult {
  ok: boolean;
  durationMs: number;
  output?: unknown;
  logs: IScriptRunLog[];
  error?: IScriptRunError;
}
