import dgram from 'node:dgram';
import { DEVICE_DISCOVERY_PORT, type IDiscoveredDevice } from '@root/shared/device.ts';
import { decodeVuespAnnouncement } from '@server/modules/devices/domain/protocols/vuespDiscovery.ts';

export type TDiscoveredItem = IDiscoveredDevice;

/**
 * Vuesp devices (ESP and Android) announce themselves periodically on the
 * discovery UDP port; the hub only listens. Android informers do not announce
 * themselves and are not part of discovery.
 * The `interval` option is kept for API compatibility with existing callers.
 */
export const scanDevices = ({ duration = 9000 }: { duration?: number; interval?: number } = {}) =>
  new Promise<TDiscoveredItem[]>((resolve, reject) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const devices = new Map<string, IDiscoveredDevice>();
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
        else resolve([...devices.values()]);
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
        if (device) devices.set(`${device.kind}:${device.port}:${device.ip}`, device);
      } catch (error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      }
    });

    socket.bind(DEVICE_DISCOVERY_PORT, () => {
      scanTimer = setTimeout(() => finish(), duration);
    });
  });
