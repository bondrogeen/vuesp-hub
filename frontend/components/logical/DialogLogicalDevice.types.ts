import type {
  ILogicalDevice,
  ILogicalDeviceView,
  ILogicalRawDevice,
  TLogicalBindingDirection,
} from '@/types';

export interface IDialogLogicalDeviceProps {
  device: ILogicalDeviceView | null;
  rawDevices: ILogicalRawDevice[];
  isSaving?: boolean;
  saveError?: string;
}

export interface IDialogLogicalDeviceEmits {
  close: [];
  save: [payload: ILogicalDevice, isCreate: boolean];
  remove: [device: ILogicalDeviceView];
  tested: [];
}

export interface ILogicalCapabilityOption {
  name: string;
  value: string;
}

export interface ILogicalDirectionOption {
  name: string;
  value: TLogicalBindingDirection;
}

export interface ILogicalIconOption {
  name: string;
  value: string;
}
