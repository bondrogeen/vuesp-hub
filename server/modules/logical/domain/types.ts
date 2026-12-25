export type TLogicalCapabilityType = 'on_off' | 'number' | 'enum' | 'color' | 'text' | 'sensor';

export type TLogicalCapabilityAccess = 'r' | 'rw';

export type TLogicalBindingDirection = 'read' | 'write' | 'both';

export type TLogicalBindingProvider = 'vuesp' | 'adapter';

export type TLogicalDeviceSource = 'vuesp' | 'manual';

export type TLogicalStateStatus = 'live' | 'stale' | 'unknown' | 'error';

export type TLogicalActionSource = 'ui' | 'voice' | 'script' | 'automation' | 'module' | 'cloud';

export type TLogicalActionResultStatus = 'confirmed' | 'accepted' | 'partial' | 'failed' | 'timeout';

export interface ILogicalCapabilityItem {
  name: string;
  value: string;
}

export interface ILogicalCapability {
  key: string;
  name: string;
  type: TLogicalCapabilityType;
  access: TLogicalCapabilityAccess;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  items?: ILogicalCapabilityItem[];
}

export interface ILogicalBindingTransform {
  kind: 'none';
}

export interface ILogicalBinding {
  id: string;
  capabilityKey: string;
  direction: TLogicalBindingDirection;
  provider: TLogicalBindingProvider;
  deviceId: string;
  entityKey: string;
  transform?: ILogicalBindingTransform;
}

export interface ILogicalExpose {
  ha: boolean;
  yandex?: boolean;
}

export interface ILogicalDevice {
  logicalId: string;
  name: string;
  area?: string;
  aliases: string[];
  icon?: string;
  parentDeviceId?: string;
  capabilities: ILogicalCapability[];
  bindings: ILogicalBinding[];
  expose: ILogicalExpose;
  source?: TLogicalDeviceSource;
}

export interface ILogicalCapabilityState {
  value: unknown;
  status: TLogicalStateStatus;
  updatedAt?: number;
  display?: unknown;
}

export interface ILogicalDeviceView extends ILogicalDevice {
  state: Record<string, ILogicalCapabilityState>;
  parentName?: string;
}

export interface ILogicalActionRequest {
  logicalId: string;
  capability: string;
  value: unknown;
  requestId?: string;
  source?: TLogicalActionSource;
}

export interface ILogicalBindingResult {
  bindingId: string;
  deviceId: string;
  entityKey: string;
  status: string;
  requestId: string;
  error?: string;
}

export interface ILogicalActionError {
  code: string;
  message: string;
  at: number;
}

export interface ILogicalActionResult {
  logicalId: string;
  capability: string;
  value: unknown;
  status: TLogicalActionResultStatus;
  pending: boolean;
  results: ILogicalBindingResult[];
  error?: ILogicalActionError;
  at: number;
}

export interface ILogicalRawConstraints {
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  items?: ILogicalCapabilityItem[];
  disabled?: number;
}

export interface ILogicalRawEntity {
  key: string;
  name: string;
  type: string;
  entityType: string;
  icon?: string;
  value?: unknown;
  available: boolean;
  writable: boolean;
  constraints?: ILogicalRawConstraints;
}

export interface ILogicalRawDevice {
  deviceId: string;
  name: string;
  ip: string;
  online: boolean;
  source?: string;
  entities: ILogicalRawEntity[];
}

export interface ILogicalRawTarget {
  deviceId: string;
  entityKey: string;
}

export interface ILogicalSyncResult {
  created: number;
  devices: ILogicalDeviceView[];
}
