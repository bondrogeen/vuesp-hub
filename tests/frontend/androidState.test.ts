import assert from 'node:assert/strict';
import { test } from 'node:test';

import { transformAndroidState } from '@/utils/androidState.ts';

test('transforms flat Android state into grouped sections and keeps unknown fields', () => {
  const input = {
    batteryLevel: 85,
    batteryStatus: 'charging',
    batteryHealth: 'good',
    batteryVoltage: 4123,
    batteryTemp: 31.5,
    screenOn: true,
    brightness: 70,
    brightnessAuto: false,
    screenTimeout: 30,
    rotation: 1,
    autoRotate: true,
    volumeMedia: 50,
    volumeRing: 30,
    volumeAlarm: 70,
    volumeNotif: 40,
    ringerMode: 'normal',
    muted: false,
    wifiConnected: true,
    wifiRssi: -55,
    ip: [192, 168, 1, 25],
    ssid: 'Home',
    cpuLoad: 0.42,
    cpuTemp: 45,
    ramTotal: 4096,
    ramFree: 2048,
    storageTotal: 65536,
    storageFree: 32000,
    foregroundApp: 'com.example.app',
    clients: 3,
    peers: 2,
    uptime: 123456,
    key: 99,
    extra: { foo: 1 },
  };

  assert.deepEqual(transformAndroidState(input), {
    battery: { level: 85, status: 'charging', health: 'good', voltage: 4123, temp: 31.5 },
    screen: { on: true, brightness: 70, auto: false, timeout: 30, rotation: 1, autoRotate: true },
    volume: { media: 50, ring: 30, alarm: 70, notification: 40, ringerMode: 'normal', muted: false },
    network: { connected: true, rssi: -55, ip: '192.168.1.25', ssid: 'Home' },
    cpu: { load: 0.42, temp: 45 },
    ram: { total: 4096, free: 2048 },
    storage: { total: 65536, free: 32000 },
    system: { foregroundApp: 'com.example.app', clients: 3, peers: 2, uptime: 123456 },
    extra: { foo: 1 },
  });

  assert.deepEqual(input.ip, [192, 168, 1, 25]);
});

test('handles missing, undefined and invalid values carefully', () => {
  assert.deepEqual(
    transformAndroidState({
      batteryLevel: undefined,
      batteryStatus: null,
      ip: '10.0.0.7',
      wifiRssi: -40,
      key: 99,
      unknown: undefined,
    }),
    {
      battery: { status: null },
      screen: {},
      volume: {},
      network: { rssi: -40, ip: '10.0.0.7' },
      cpu: {},
      ram: {},
      storage: {},
      system: {},
    },
  );

  assert.deepEqual(transformAndroidState({ ip: [1, 2] }).network, { ip: [1, 2] });
  assert.deepEqual(transformAndroidState({ ip: [1, 2, 3, 999] }).network, { ip: [1, 2, 3, 999] });
  assert.deepEqual(transformAndroidState({}).battery, {});
  assert.deepEqual(transformAndroidState({}).system, {});
});
