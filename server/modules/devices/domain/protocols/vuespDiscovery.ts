import { isIP } from 'node:net';
import type { IDiscoveredDevice } from '@root/shared/device.ts';

/**
 * Vuesp announces itself with a 5-byte binary packet (packet type 0x01 +
 * big-endian device id) on UDP port 12345. Identity beyond the id is obtained
 * over WebSocket after the device is added. Pre-6.7 legacy discovery frames
 * are not supported.
 */
export const decodeVuespAnnouncement = (message: Buffer, address: string): IDiscoveredDevice | null => {
  if (!Buffer.isBuffer(message) || message.length !== 5 || message[0] !== 0x01 || isIP(address) === 0) return null;

  const deviceId = message.readUInt32BE(1);
  if (deviceId === 0 || deviceId === 0xffffffff) return null;

  return {
    command: 98,
    firmware: [0, 0, 0],
    deviceId,
    name: `vuesp-${deviceId.toString(16).toUpperCase().padStart(8, '0')}`,
    ip: address,
    source: 'announce',
  };
};
