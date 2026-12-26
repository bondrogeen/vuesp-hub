import type {
  ILogicalActionBusy,
  ILogicalCapability,
  ILogicalDeviceGroup,
  ILogicalDeviceView,
} from '@/types';

export interface ILogicalDeviceListProps {
  groups: ILogicalDeviceGroup[];
  selectedId: string | null;
  actionBusy?: ILogicalActionBusy | null;
}

export interface ILogicalDeviceListEmits {
  select: [device: ILogicalDeviceView];
  action: [device: ILogicalDeviceView, capability: ILogicalCapability, value: boolean];
}
