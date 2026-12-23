import { isIP } from 'node:net';
import type { IDiscoveredDevice, TDeviceKind } from '@root/shared/device.ts';

const ANNOUNCE_PACKET_TYPE = 0x07;
const ANNOUNCE_LENGTH = 8;

const KINDS: Record<number, TDeviceKind> = {
  1: 'esp',
  2: 'android',
};

/**
 * Vuesp devices announce themselves with an 8-byte binary packet on UDP port
 * 12345: packet type 0x07, big-endian device id, kind byte and big-endian HTTP
 * port. The legacy 5-byte 0x01 frame is not supported.
 */
export const decodeVuespAnnouncement = (message: Buffer, address: string): IDiscoveredDevice | null => {
  if (
    !Buffer.isBuffer(message) ||
    message.length !== ANNOUNCE_LENGTH ||
    message[0] !== ANNOUNCE_PACKET_TYPE ||
    isIP(address) === 0
  ) {
    return null;
  }

  const deviceId = message.readUInt32BE(1);
  if (deviceId === 0 || deviceId === 0xffffffff) return null;

  const kind = KINDS[message[5]];
  if (!kind) return null;

  const port = message.readUInt16BE(6);
  if (port === 0) return null;

  return {
    command: 98,
    firmware: [0, 0, 0],
    deviceId,
    name: `vuesp-${deviceId.toString(16).toUpperCase().padStart(8, '0')}`,
    ip: address,
    source: 'announce',
    kind,
    port,
  };
};
