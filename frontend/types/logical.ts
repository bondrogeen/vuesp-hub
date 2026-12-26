export type TLogicalCapabilityType = 'on_off' | 'number' | 'enum' | 'color' | 'text' | 'sensor';

export type TLogicalCapabilityAccess = 'r' | 'rw';

export type TLogicalBindingDirection = 'read' | 'write' | 'both';

export type TLogicalBindingProvider = 'vuesp' | 'adapter';

export type TLogicalDeviceSource = 'vuesp' | 'manual';

export type TLogicalStateStatus = 'live' | 'stale' | 'unknown' | 'error';

export type TLogicalActionStatus = 'confirmed' | 'accepted' | 'partial' | 'failed' | 'timeout';

export type TLogicalStatusTone = 'gray' | 'green' | 'amber' | 'red';

export type TLogicalSourceFilter = 'all' | TLogicalDeviceSource;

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

export interface ILogicalDeviceExpose {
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
  expose: ILogicalDeviceExpose;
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

export interface ILogicalRawEntity {
  key: string;
  name: string;
  type: string;
  entityType?: string;
  icon?: string;
  value?: unknown;
  available?: boolean;
  writable?: boolean;
  constraints?: Record<string, unknown>;
}

export interface ILogicalRawDevice {
  deviceId: string;
  name: string;
  ip?: string;
  online?: boolean;
  source?: string;
  entities: ILogicalRawEntity[];
}

export interface ILogicalActionResultItem {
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
  status: TLogicalActionStatus;
  pending: boolean;
  results: ILogicalActionResultItem[];
  error?: ILogicalActionError;
}

export interface ILogicalDevicesResponse {
  devices: ILogicalDeviceView[];
}

export interface ILogicalRawResponse {
  devices: ILogicalRawDevice[];
}

export interface ILogicalSyncResponse {
  created: number;
  devices: ILogicalDeviceView[];
}

export interface ILogicalDeviceResponse {
  device: ILogicalDeviceView;
}

export interface ILogicalRawEntityOption {
  name: string;
  value: string;
  deviceId: string;
  entityKey: string;
  provider: TLogicalBindingProvider;
  deviceName: string;
  entity: ILogicalRawEntity;
}

export interface ILogicalDeviceGroup {
  key: string;
  parentName?: string;
  devices: ILogicalDeviceView[];
}

export interface ILogicalActionBusy {
  logicalId: string;
  capabilityKey: string;
}

export interface ILogicalValueLabels {
  on: string;
  off: string;
  empty?: string;
  unknown?: string;
}
