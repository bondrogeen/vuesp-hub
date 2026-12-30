import { readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { APP_VERSION } from '@shared/version.ts';

import type { IHaEntity, THaAttributeValue } from './mapping.ts';

const SYSTEM_AREA = 'Хаб';
const SYSTEM_DEVICE_ID = 'hub-system';
const SYSTEM_OBJECT_ID = 'hub-system';

const HWMON_ROOT = '/sys/class/hwmon';
const THERMAL_ROOT = '/sys/class/thermal';
const CPU_TEMP_SENSOR_PRIORITY = [
  'k10temp',
  'zenpower',
  'coretemp',
  'cpu_thermal',
  'soc_thermal',
  'acpitz',
] as const;
const MIN_VALID_CPU_TEMP_C = 0;
const MAX_VALID_CPU_TEMP_C = 150;
const BYTES_IN_MB = 1024 * 1024;

export interface ISystemEntityInfo {
  cpuTempC?: number;
  cpuLoadPercent: number;
  memoryPercent: number;
  memoryTotalMb: number;
  memoryUsedMb: number;
  memoryFreeMb: number;
  hubUptimeSeconds: number;
  now: Date;
  devicesCount: number;
  entitiesCount: number;
  platform: string;
  hostname: string;
  appVersion?: string;
}

interface ICollectSystemInfoOptions {
  devicesCount: number;
  entitiesCount: number;
}

interface ITempCandidate {
  celsius: number;
  rank: number;
  order: number;
}

const round1 = (value: number): number => {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 10) / 10;
};

const clamp = (value: number, min: number, max: number): number => {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
};

const readTextSafe = (filePath: string): string | undefined => {
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return undefined;
  }
};

const readDirSafe = (directory: string): string[] => {
  try {
    return readdirSync(directory);
  } catch {
    return [];
  }
};

const sensorRank = (name: string): number => {
  const normalized = name.trim().toLowerCase();
  const index = CPU_TEMP_SENSOR_PRIORITY.findIndex(candidate => candidate === normalized);
  return index === -1 ? CPU_TEMP_SENSOR_PRIORITY.length : index;
};

const parseMillidegrees = (raw: string | undefined): number | undefined => {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  const numeric = Number.parseFloat(text);
  if (!Number.isFinite(numeric)) return undefined;
  const celsius = numeric / 1000;
  if (celsius <= MIN_VALID_CPU_TEMP_C || celsius > MAX_VALID_CPU_TEMP_C) return undefined;
  return round1(celsius);
};

const temperatureFiles = (directory: string): string[] =>
  readDirSafe(directory)
    .filter(name => /^temp\d+_input$/.test(name))
    .sort((left, right) => {
      const leftNumber = Number.parseInt(left.replace(/^temp|_input$/g, ''), 10);
      const rightNumber = Number.parseInt(right.replace(/^temp|_input$/g, ''), 10);
      if (leftNumber !== rightNumber) return leftNumber - rightNumber;
      return left.localeCompare(right);
    });

const readHwmonTempCandidates = (): ITempCandidate[] => {
  const candidates: ITempCandidate[] = [];
  let order = 0;
  const entries = readDirSafe(HWMON_ROOT)
    .filter(name => /^hwmon\d+$/.test(name))
    .sort();
  for (const entry of entries) {
    const directory = path.join(HWMON_ROOT, entry);
    const name = readTextSafe(path.join(directory, 'name'))?.trim().toLowerCase() ?? '';
    const rank = sensorRank(name);
    if (rank >= CPU_TEMP_SENSOR_PRIORITY.length) continue;
    for (const file of temperatureFiles(directory)) {
      const celsius = parseMillidegrees(readTextSafe(path.join(directory, file)));
      if (celsius === undefined) continue;
      candidates.push({ celsius, rank, order });
      order += 1;
      break;
    }
  }
  return candidates;
};

const readThermalZoneTempCandidates = (): ITempCandidate[] => {
  const candidates: ITempCandidate[] = [];
  let order = 0;
  const entries = readDirSafe(THERMAL_ROOT)
    .filter(name => /^thermal_zone\d+$/.test(name))
    .sort();
  for (const entry of entries) {
    const directory = path.join(THERMAL_ROOT, entry);
    const type = readTextSafe(path.join(directory, 'type'))?.trim().toLowerCase() ?? '';
    const rank = sensorRank(type);
    const celsius = parseMillidegrees(readTextSafe(path.join(directory, 'temp')));
    if (celsius === undefined) continue;
    candidates.push({ celsius, rank, order });
    order += 1;
  }
  return candidates;
};

const readCpuTempC = (): number | undefined => {
  if (process.platform !== 'linux') return undefined;
  const candidates = [...readHwmonTempCandidates(), ...readThermalZoneTempCandidates()];
  if (!candidates.length) return undefined;
  candidates.sort((left, right) => (left.rank - right.rank) || (left.order - right.order));
  return candidates[0]?.celsius;
};

const readCpuTimesLoadPercent = (cpus: ReturnType<typeof os.cpus>): number => {
  let total = 0;
  let idle = 0;
  for (const cpu of cpus) {
    const times = cpu.times;
    total += times.user + times.nice + times.sys + times.idle + times.irq;
    idle += times.idle;
  }
  if (total <= 0) return 0;
  return round1(clamp(((total - idle) / total) * 100, 0, 100));
};

const readCpuLoadPercent = (): number => {
  const cpus = os.cpus();
  const loadavg = os.loadavg();
  const first = Array.isArray(loadavg) ? loadavg[0] : undefined;
  if (process.platform !== 'win32' && typeof first === 'number' && Number.isFinite(first)) {
    const count = cpus.length > 0 ? cpus.length : 1;
    return round1(clamp((first / count) * 100, 0, 100));
  }
  return readCpuTimesLoadPercent(cpus);
};

const readMemory = (): Pick<ISystemEntityInfo, 'memoryPercent' | 'memoryTotalMb' | 'memoryUsedMb' | 'memoryFreeMb'> => {
  const totalBytes = Math.max(0, os.totalmem());
  const freeBytes = Math.max(0, Math.min(totalBytes, os.freemem()));
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const totalMb = Math.max(0, Math.round(totalBytes / BYTES_IN_MB));
  const usedMb = Math.min(totalMb, Math.max(0, Math.round(usedBytes / BYTES_IN_MB)));
  const freeMb = Math.max(0, totalMb - usedMb);
  const memoryPercent = totalBytes > 0
    ? round1(clamp((usedBytes / totalBytes) * 100, 0, 100))
    : 0;
  return {
    memoryPercent,
    memoryTotalMb: totalMb,
    memoryUsedMb: usedMb,
    memoryFreeMb: freeMb,
  };
};

const readHostname = (): string => {
  try {
    return os.hostname();
  } catch {
    return '';
  }
};

export const collectSystemInfo = ({ devicesCount, entitiesCount }: ICollectSystemInfoOptions): ISystemEntityInfo => {
  const cpuTempC = readCpuTempC();
  const memory = readMemory();
  return {
    ...(cpuTempC !== undefined ? { cpuTempC } : {}),
    cpuLoadPercent: readCpuLoadPercent(),
    ...memory,
    hubUptimeSeconds: Math.max(0, Math.floor(process.uptime())),
    now: new Date(),
    devicesCount: Math.max(0, Math.trunc(devicesCount)),
    entitiesCount: Math.max(0, Math.trunc(entitiesCount)),
    platform: process.platform,
    hostname: readHostname(),
    appVersion: APP_VERSION,
  };
};

const formatUptime = (seconds: number): string => {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const secs = total % 60;
  if (days > 0) return hours > 0 ? `${days} д ${hours} ч` : `${days} д`;
  if (hours > 0) return minutes > 0 ? `${hours} ч ${minutes} мин` : `${hours} ч`;
  if (minutes > 0) return `${minutes} мин`;
  return `${secs} с`;
};

const formatLocalDateTime = (date: Date): string => {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  try {
    return date.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return date.toISOString();
  }
};

const numberState = (value: number): string => String(round1(Number.isFinite(value) ? value : 0));

const systemEntity = (
  key: string,
  name: string,
  state: string,
  attributes: Record<string, THaAttributeValue>,
): IHaEntity => ({
  id: `sensor.hub_${key}`,
  objectId: SYSTEM_OBJECT_ID,
  name,
  domain: 'sensor',
  area: SYSTEM_AREA,
  deviceId: SYSTEM_DEVICE_ID,
  sourceKey: `hub.${key}`,
  state,
  attributes,
});

export const buildSystemEntities = (info: ISystemEntityInfo): IHaEntity[] => {
  const entities: IHaEntity[] = [];

  if (info.cpuTempC !== undefined && Number.isFinite(info.cpuTempC)) {
    entities.push(systemEntity(
      'cpu_temp',
      'Температура CPU',
      numberState(info.cpuTempC),
      {
        unit_of_measurement: '°C',
        device_class: 'temperature',
      },
    ));
  }

  entities.push(systemEntity(
    'cpu_load',
    'Загрузка CPU',
    numberState(info.cpuLoadPercent),
    { unit_of_measurement: '%' },
  ));

  entities.push(systemEntity(
    'memory_used',
    'Использовано памяти',
    numberState(info.memoryPercent),
    {
      unit_of_measurement: '%',
      memory_total_mb: info.memoryTotalMb,
      memory_used_mb: info.memoryUsedMb,
      memory_free_mb: info.memoryFreeMb,
    },
  ));

  const uptimeSeconds = Math.max(0, Math.trunc(info.hubUptimeSeconds));
  entities.push(systemEntity(
    'uptime',
    'Время работы хаба',
    formatUptime(uptimeSeconds),
    { uptime_seconds: uptimeSeconds },
  ));

  const iso = info.now instanceof Date && !Number.isNaN(info.now.getTime())
    ? info.now.toISOString()
    : '';
  entities.push(systemEntity(
    'time',
    'Текущее время',
    formatLocalDateTime(info.now),
    { iso },
  ));

  const devicesCount = Math.max(0, Math.trunc(info.devicesCount));
  const entitiesCount = Math.max(0, Math.trunc(info.entitiesCount));
  const summaryAttributes: Record<string, THaAttributeValue> = {
    devices_count: devicesCount,
    entities_count: entitiesCount,
    platform: info.platform,
    hostname: info.hostname,
  };
  if (info.appVersion) summaryAttributes.app_version = info.appVersion;
  entities.push(systemEntity(
    'summary',
    'Сводка хаба',
    `Устройств: ${devicesCount}, сущностей: ${entitiesCount}`,
    summaryAttributes,
  ));

  return entities;
};
