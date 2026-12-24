import type {
  IDiscoveredDevice,
  TDeviceKind,
  TDeviceProtocol,
} from '@/types';

export interface IDiscoveredRegistryDevice {
  protocol?: TDeviceProtocol;
  kind?: TDeviceKind;
  port?: number;
  deviceId?: number | string;
  ip: string;
}

export const isSameDeviceIdentity = (
  left: { kind?: TDeviceKind; deviceId?: number | string },
  right: { kind?: TDeviceKind; deviceId?: number | string },
): boolean => {
  if (left.kind === undefined || right.kind === undefined) return false;
  if (left.deviceId === undefined || right.deviceId === undefined) return false;
  return left.kind === right.kind && String(left.deviceId) === String(right.deviceId);
};

const deviceIdentityKey = (kind: TDeviceKind, deviceId: number | string): string =>
  `${kind}:${String(deviceId)}`;

const isRegisteredMatch = (found: IDiscoveredDevice, registered: IDiscoveredRegistryDevice): boolean => {
  const kind = registered.protocol === 'phone' ? 'phone' : (registered.kind ?? 'esp');
  if (kind !== found.kind) return false;
  return isSameDeviceIdentity(
    { kind, deviceId: found.deviceId },
    { kind, deviceId: registered.deviceId },
  );
};

export const mergeDiscoveredDevices = (
  scanned: ReadonlyArray<IDiscoveredDevice>,
  registered: ReadonlyArray<IDiscoveredRegistryDevice>,
): IDiscoveredDevice[] => {
  const devices = new Map<string, IDiscoveredDevice>();

  for (const found of scanned) {
    if (registered.some(device => isRegisteredMatch(found, device))) continue;
    // Last announce wins so rescans replace stale cached IP/port.
    devices.set(deviceIdentityKey(found.kind, found.deviceId), found);
  }

  return [...devices.values()];
};
