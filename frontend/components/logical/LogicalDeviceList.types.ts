import type {
  ILogicalActionBusy,
  ILogicalCapability,
  ILogicalDeviceGroup,
  ILogicalDeviceView,
} from '@/types';

export interface ILogicalDeviceListProps {
  groups: ILogicalDeviceGroup[];
  expandedId?: string | null;
  actionBusy?: ILogicalActionBusy | null;
}

export interface ILogicalDeviceListEmits {
  toggle: [device: ILogicalDeviceView];
  select: [device: ILogicalDeviceView];
  action: [device: ILogicalDeviceView, capability: ILogicalCapability, value: boolean];
}

export interface ILogicalDeviceListSlots {
  details?: (props: { device: ILogicalDeviceView }) => unknown;
}
