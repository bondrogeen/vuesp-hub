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

const isRegisteredMatch = (found: IDiscoveredDevice, registered: IDiscoveredRegistryDevice): boolean => {
  const kind = registered.kind ?? 'esp';
  const port = registered.port ?? (kind === 'esp' ? 80 : 8080);
  if (kind !== found.kind || port !== found.port) return false;
  return registered.ip === found.ip
    || (registered.deviceId !== undefined && String(registered.deviceId) === String(found.deviceId));
};

export const mergeDiscoveredDevices = (
  scanned: ReadonlyArray<IDiscoveredDevice>,
  registered: ReadonlyArray<IDiscoveredRegistryDevice>,
): IDiscoveredDevice[] => {
  const devices: IDiscoveredDevice[] = [];
  const seenIds = new Set<string>();
  const seenIps = new Set<string>();

  for (const found of scanned) {
    if (registered.some(device => isRegisteredMatch(found, device))) continue;
    const idKey = `${found.kind}:${found.port}:${found.deviceId}`;
    const ipKey = `${found.kind}:${found.port}:${found.ip}`;
    if (seenIds.has(idKey) || seenIps.has(ipKey)) continue;
    devices.push(found);
    seenIds.add(idKey);
    seenIps.add(ipKey);
  }

  return devices;
};
