import type { IDiscoveredDevice, TDeviceWithProtocol } from '@/types';

export enum DeviceListAction {
  REMOVE = 1,
}

export interface IDeviceListMenu {
  name: string;
  type?: DeviceListAction;
}

export interface IRegisteredDeviceListItem {
  kind: 'registered';
  key: string;
  device: TDeviceWithProtocol;
}

export interface IDiscoveredDeviceListItem {
  kind: 'discovered';
  key: string;
  device: IDiscoveredDevice;
}

export type TDeviceListItem = IRegisteredDeviceListItem | IDiscoveredDeviceListItem;
