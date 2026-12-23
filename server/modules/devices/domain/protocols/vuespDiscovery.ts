import { isIP } from 'node:net';
import { isRecordValue, type IDiscoveredDevice } from '@root/shared/device.ts';
import {
  PHONE_ANNOUNCE_TYPE,
  phoneDeviceId,
  phoneRawId,
  type IDiscoveredPhone,
} from '@root/shared/phone.ts';

const MAX_PHONE_ID_LENGTH = 128;
const MAX_PHONE_NAME_LENGTH = 64;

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

/**
 * The Android informer broadcasts `0x02` followed by a UTF-8 JSON payload on
 * UDP port 12345. Malformed packets are ignored so discovery keeps going.
 */
export const decodePhoneAnnouncement = (message: Buffer, address: string): IDiscoveredPhone | null => {
  if (!Buffer.isBuffer(message) || message.length <= 1 || message[0] !== PHONE_ANNOUNCE_TYPE || isIP(address) === 0) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(message.subarray(1).toString('utf8'));
  } catch {
    return null;
  }
  if (!isRecordValue(parsed) || typeof parsed.deviceId !== 'string') return null;

  const rawCandidate = parsed.deviceId.trim();
  if (!rawCandidate || rawCandidate.length > MAX_PHONE_ID_LENGTH) return null;
  const rawId = phoneRawId(rawCandidate);
  if (!rawId || rawId.length > MAX_PHONE_ID_LENGTH) return null;

  const trimmedName = typeof parsed.name === 'string' ? parsed.name.trim() : '';
  const name = trimmedName ? trimmedName.slice(0, MAX_PHONE_NAME_LENGTH) : `Android ${rawId}`;

  return {
    kind: 'phone',
    deviceId: phoneDeviceId(rawId),
    rawId,
    name,
    ip: address,
    source: 'announce',
  };
};
