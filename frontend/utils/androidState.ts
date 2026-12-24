const KNOWN_SOURCE_KEYS = new Set([
  'batteryLevel',
  'batteryStatus',
  'batteryHealth',
  'batteryVoltage',
  'batteryTemp',
  'screenOn',
  'brightness',
  'brightnessAuto',
  'screenTimeout',
  'rotation',
  'autoRotate',
  'volumeMedia',
  'volumeRing',
  'volumeAlarm',
  'volumeNotif',
  'ringerMode',
  'muted',
  'wifiConnected',
  'wifiRssi',
  'ip',
  'ssid',
  'cpuLoad',
  'cpuTemp',
  'ramTotal',
  'ramFree',
  'storageTotal',
  'storageFree',
  'clients',
  'peers',
  'foregroundApp',
  'uptime',
  'key',
]);

const isIpv4Bytes = (value: unknown): value is number[] =>
  Array.isArray(value)
  && value.length === 4
  && value.every(part => typeof part === 'number' && Number.isInteger(part) && part >= 0 && part <= 255);

const formatIp = (value: unknown): unknown => (isIpv4Bytes(value) ? value.join('.') : value);

export const transformAndroidState = (data: Record<string, unknown>): Record<string, unknown> => {
  const battery: Record<string, unknown> = {};
  const screen: Record<string, unknown> = {};
  const volume: Record<string, unknown> = {};
  const network: Record<string, unknown> = {};
  const cpu: Record<string, unknown> = {};
  const ram: Record<string, unknown> = {};
  const storage: Record<string, unknown> = {};
  const system: Record<string, unknown> = {};

  if (data.batteryLevel !== undefined) battery.level = data.batteryLevel;
  if (data.batteryStatus !== undefined) battery.status = data.batteryStatus;
  if (data.batteryHealth !== undefined) battery.health = data.batteryHealth;
  if (data.batteryVoltage !== undefined) battery.voltage = data.batteryVoltage;
  if (data.batteryTemp !== undefined) battery.temp = data.batteryTemp;

  if (data.screenOn !== undefined) screen.on = data.screenOn;
  if (data.brightness !== undefined) screen.brightness = data.brightness;
  if (data.brightnessAuto !== undefined) screen.auto = data.brightnessAuto;
  if (data.screenTimeout !== undefined) screen.timeout = data.screenTimeout;
  if (data.rotation !== undefined) screen.rotation = data.rotation;
  if (data.autoRotate !== undefined) screen.autoRotate = data.autoRotate;

  if (data.volumeMedia !== undefined) volume.media = data.volumeMedia;
  if (data.volumeRing !== undefined) volume.ring = data.volumeRing;
  if (data.volumeAlarm !== undefined) volume.alarm = data.volumeAlarm;
  if (data.volumeNotif !== undefined) volume.notification = data.volumeNotif;
  if (data.ringerMode !== undefined) volume.ringerMode = data.ringerMode;
  if (data.muted !== undefined) volume.muted = data.muted;

  if (data.wifiConnected !== undefined) network.connected = data.wifiConnected;
  if (data.wifiRssi !== undefined) network.rssi = data.wifiRssi;
  if (data.ip !== undefined) network.ip = formatIp(data.ip);
  if (data.ssid !== undefined) network.ssid = data.ssid;

  if (data.cpuLoad !== undefined) cpu.load = data.cpuLoad;
  if (data.cpuTemp !== undefined) cpu.temp = data.cpuTemp;

  if (data.ramTotal !== undefined) ram.total = data.ramTotal;
  if (data.ramFree !== undefined) ram.free = data.ramFree;

  if (data.storageTotal !== undefined) storage.total = data.storageTotal;
  if (data.storageFree !== undefined) storage.free = data.storageFree;

  if (data.foregroundApp !== undefined) system.foregroundApp = data.foregroundApp;
  if (data.clients !== undefined) system.clients = data.clients;
  if (data.peers !== undefined) system.peers = data.peers;
  if (data.uptime !== undefined) system.uptime = data.uptime;

  const state: Record<string, unknown> = {
    battery,
    screen,
    volume,
    network,
    cpu,
    ram,
    storage,
    system,
  };

  for (const [key, value] of Object.entries(data)) {
    if (key === 'key' || KNOWN_SOURCE_KEYS.has(key) || value === undefined) continue;
    state[key] = value;
  }

  return state;
};
