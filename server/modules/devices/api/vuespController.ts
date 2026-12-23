import dgram from 'node:dgram';
import type { IDiscoveredDevice } from '@root/shared/device.ts';
import { PHONE_ANNOUNCE_PORT, type IDiscoveredPhone } from '@root/shared/phone.ts';
import {
  decodePhoneAnnouncement,
  decodeVuespAnnouncement,
} from '@server/modules/devices/domain/protocols/vuespDiscovery.ts';

export type TDiscoveredItem = IDiscoveredDevice | IDiscoveredPhone;

/**
 * Vuesp devices and Android informers announce themselves periodically on the
 * same UDP port; the hub only listens.
 * The `interval` option is kept for API compatibility with existing callers.
 */
export const scanDevices = ({ duration = 9000 }: { duration?: number; interval?: number } = {}) =>
  new Promise<TDiscoveredItem[]>((resolve, reject) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const devices = new Map<string, IDiscoveredDevice>();
    const phones = new Map<string, IDiscoveredPhone>();
    let scanTimer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;

    const finish = (error?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(scanTimer);
      socket.removeAllListeners('error');
      socket.removeAllListeners('message');
      const settle = () => {
        if (error) reject(error);
        else resolve([...devices.values(), ...phones.values()]);
      };
      try {
        socket.close(settle);
      } catch (closeError) {
        reject(error || closeError);
      }
    };

    socket.on('error', finish);
    socket.on('message', (message, remote) => {
      try {
        const device = decodeVuespAnnouncement(message, remote.address);
        if (device) {
          devices.set(device.ip, device);
          return;
        }
        const phone = decodePhoneAnnouncement(message, remote.address);
        if (phone) phones.set(phone.deviceId, phone);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });

    socket.bind(PHONE_ANNOUNCE_PORT, () => {
      scanTimer = setTimeout(() => finish(), duration);
    });
  });
