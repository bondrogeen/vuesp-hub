import type {
  ILogicalActionBusy,
  ILogicalCapability,
  ILogicalDevice,
  ILogicalDeviceView,
  ILogicalRawDevice,
  TLogicalBindingDirection,
  TLogicalCapabilityAccess,
  TLogicalCapabilityType,
} from '@/types';

export type TLogicalCapabilityTemplate = 'switch' | 'sensor' | 'mode';

export type TLogicalCapabilityNumberField = 'min' | 'max' | 'step';

export interface ILogicalCapabilityDraft extends ILogicalCapability {
  draftId: string;
  isNew: boolean;
}

export interface ILogicalDeviceDetailProps {
  device: ILogicalDeviceView | null;
  isCreate: boolean;
  rawDevices: ILogicalRawDevice[];
  isSaving?: boolean;
  isDeleting?: boolean;
  saveError?: string;
  actionBusy?: ILogicalActionBusy | null;
}

export interface ILogicalDeviceDetailEmits {
  close: [];
  save: [payload: ILogicalDevice, isCreate: boolean];
  remove: [device: ILogicalDeviceView];
  action: [device: ILogicalDeviceView, capability: ILogicalCapability, value: boolean];
}

export interface ILogicalCapabilityOption {
  name: string;
  value: string;
}

export interface ILogicalCapabilityTypeOption {
  name: string;
  value: TLogicalCapabilityType;
}

export interface ILogicalCapabilityAccessOption {
  name: string;
  value: TLogicalCapabilityAccess;
}

export interface ILogicalDirectionOption {
  name: string;
  value: TLogicalBindingDirection;
}

export interface ILogicalIconOption {
  name: string;
  value: string;
}

export interface ILogicalDeviceDetailDraftState {
  name: string;
  logicalId: string;
  area: string;
  aliasesText: string;
  icon: string;
  exposeHa: boolean;
}
