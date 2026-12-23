import type { IDashboardItem } from 'vuesp-dashboard-core';

import type { IDeviceCreateInput, IDeviceRecord, TDeviceProtocol } from '@root/shared/device.ts';

export type {
  IDeviceCommand,
  TDeviceCommandPayload,
  IDeviceCreateInput,
  IDeviceEventPayload,
  IDeviceRecord,
  IDeviceUpdateInput,
  IDiscoveredDevice,
  TDeviceKind,
  TDeviceProtocol,
  TTargetedDeviceCommand,
} from '@root/shared/device.ts';

export interface IDeviceListItem {
  id?: number;
  uuid?: string;
  legacyId?: number;
  ip: string;
  name: string;
  online?: boolean | null;
  list?: IDeviceListEntry[];
  enums?: Record<string, Record<string, number>>;
}

export interface IDeviceListEntry extends IDashboardItem {
  value?: unknown;
  valueTo?: unknown;
}

export type TDeviceFormInput = Omit<IDeviceCreateInput, 'deviceId'> & {
  id?: number;
  command?: number;
  deviceId: number | string;
  protocol?: TDeviceProtocol;
};

export type TDeviceWithProtocol = Omit<IDeviceRecord, 'deviceId'> & {
  deviceId: number | string;
  protocol?: TDeviceProtocol;
};

export type TRegisteredDevice = IDeviceRecord;
