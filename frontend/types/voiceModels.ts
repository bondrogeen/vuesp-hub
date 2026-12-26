import type {
  IVoiceModelInstalled,
  IVoiceModelOperation,
  IVoiceModelsCatalog,
  IVoiceSystemInfo,
  TVoiceModelEngine,
  TVoiceModelKind,
} from '@root/shared/voiceModels.ts';

export type TVoiceModelFilter = 'all' | TVoiceModelKind;
export type TVoiceModelSourceMode = 'file' | 'url' | 'path' | 'ollama';
export type TVoiceCatalogAction = 'install' | 'pull' | 'external';

export interface IVoiceModelsOverviewResponse {
  catalog: IVoiceModelsCatalog;
  installed: IVoiceModelInstalled[];
  system: IVoiceSystemInfo;
  operations: IVoiceModelOperation[];
}

export interface IVoiceModelsCatalogResponse {
  catalog: IVoiceModelsCatalog;
}

export interface IVoiceModelOperationResponse {
  operation: IVoiceModelOperation;
}

export interface IVoiceModelUploadResponse {
  operation: IVoiceModelOperation;
  installed: IVoiceModelInstalled;
}

export interface IVoiceModelDeleteResponse {
  ok: boolean;
}

export interface IVoiceModelInstallRequest {
  id: string;
  acceptLicense?: boolean;
}

export interface IVoiceModelInstallUrlRequest {
  url: string;
  token?: string;
  id?: string;
  name?: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  acceptLicense?: boolean;
}

export interface IVoiceModelImportRequest {
  path: string;
  id?: string;
  name?: string;
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  licenseName?: string;
  acceptLicense?: boolean;
}

export interface IVoiceModelOllamaPullRequest {
  model: string;
}

export interface IVoiceModelOllamaDeleteRequest {
  name: string;
}

export interface IVoiceModelUploadMeta {
  kind: TVoiceModelKind;
  engine: TVoiceModelEngine;
  filename: string;
  id?: string;
  name?: string;
  acceptLicense?: boolean;
}

export interface IVoiceModelUploadProgress {
  loaded: number;
  total?: number;
  percent?: number;
}

