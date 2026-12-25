import type { ILogicalCapability, ILogicalDeviceView } from '@/types';

export interface ILogicalDeviceCardProps {
  device: ILogicalDeviceView;
  busyCapabilityKey?: string;
  isExposeBusy?: boolean;
}

export interface ILogicalDeviceCardEmits {
  edit: [device: ILogicalDeviceView];
  remove: [device: ILogicalDeviceView];
  expose: [device: ILogicalDeviceView, value: boolean];
  action: [device: ILogicalDeviceView, capability: ILogicalCapability, value: boolean];
}
