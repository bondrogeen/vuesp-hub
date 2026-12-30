import type {
  IBuilderAdvancedFields,
  IBuilderBoard,
  IBuilderEstimate,
  IBuilderModule,
  IBuilderPreset,
  IBuilderVersion,
  TBoardId,
  TFirmwareVersion,
  TModuleId,
  TPresetId,
  TScriptProfile,
} from './types.ts';

export const DEFAULT_DEVICE_NAME = 'vuesp.device';
export const DEFAULT_VERSION: TFirmwareVersion = '7.2.0';
export const DEFAULT_BOARD: TBoardId = 'esp32';
export const DEFAULT_PRESET: TPresetId = 'standard';
export const DEFAULT_PROFILE: TScriptProfile = 'standard';

const BASE_FLASH_KB = 560;
const BASE_RAM_KB = 96;
const BASE_LITTLEFS_KB = 64;

export const VERSIONS: readonly IBuilderVersion[] = [
  { version: '7.2.0', key: 'current' },
  { version: '7.1.3', key: 'previous' },
];

export const BOARDS: readonly IBuilderBoard[] = [
  {
    id: 'esp32',
    configBoard: 'esp32',
    flashKb: 4096,
    tags: ['wifi', 'ble', 'i2c', 'serial', 'ethernet', 'modbus'],
  },
  {
    id: 'esp32c3',
    configBoard: 'esp32-c3-devkitm-1',
    flashKb: 4096,
    tags: ['wifi', 'ble', 'i2c', 'modbus'],
  },
  {
    id: 'esp32s3',
    configBoard: 'esp32-s3',
    flashKb: 16384,
    tags: ['wifi', 'ble', 'i2c', 'serial', 'usb', 'modbus'],
  },
  {
    id: 'esp8266',
    configBoard: 'esp8266',
    flashKb: 4096,
    tags: ['wifi', 'i2c'],
  },
  {
    id: 'pico32',
    configBoard: 'pico32',
    flashKb: 4096,
    tags: ['wifi', 'ble', 'i2c', 'serial', 'ethernet', 'modbus'],
  },
];

export const MODULES: readonly IBuilderModule[] = [
  { id: 'dashboard', category: 'web', boards: null, flashKb: 180, ramKb: 28, littlefsKb: 0 },
  { id: 'discovery', category: 'network', boards: null, flashKb: 60, ramKb: 10, littlefsKb: 0 },
  { id: 'script', category: 'script', boards: null, flashKb: 240, ramKb: 32, littlefsKb: 64 },
  { id: 'storage', category: 'web', boards: null, flashKb: 90, ramKb: 14, littlefsKb: 256 },
  { id: 'i2c', category: 'integration', boards: null, flashKb: 40, ramKb: 6, littlefsKb: 0 },
  {
    id: 'modbus',
    category: 'integration',
    boards: ['esp32', 'esp32c3', 'esp32s3', 'pico32'],
    flashKb: 110,
    ramKb: 14,
    littlefsKb: 0,
  },
  {
    id: 'serial',
    category: 'integration',
    boards: ['esp32', 'esp32s3', 'pico32'],
    flashKb: 70,
    ramKb: 8,
    littlefsKb: 0,
  },
  {
    id: 'ethernet',
    category: 'network',
    boards: ['esp32', 'pico32'],
    flashKb: 160,
    ramKb: 22,
    littlefsKb: 0,
  },
  {
    id: 'usb',
    category: 'integration',
    boards: ['esp32s3'],
    flashKb: 80,
    ramKb: 10,
    littlefsKb: 0,
  },
];

export const PRESETS: readonly IBuilderPreset[] = [
  { id: 'light', modules: ['dashboard', 'discovery', 'storage'] },
  { id: 'standard', modules: ['dashboard', 'discovery', 'script', 'storage'] },
  { id: 'standardI2c', modules: ['dashboard', 'discovery', 'script', 'storage', 'i2c'] },
  { id: 'modbus', modules: ['dashboard', 'discovery', 'script', 'storage', 'modbus'] },
  { id: 'modbusSerial', modules: ['dashboard', 'discovery', 'script', 'storage', 'modbus', 'serial'] },
  { id: 'ethernet', modules: ['dashboard', 'discovery', 'script', 'storage', 'ethernet'] },
  { id: 'usb', modules: ['dashboard', 'discovery', 'script', 'storage', 'usb'] },
  { id: 'full', modules: [], isFull: true },
];

export const DEFAULT_ADVANCED: IBuilderAdvancedFields = {
  serialRx: '16',
  serialTx: '17',
  usbTx: '17',
  usbRx: '18',
  usbEn: '4',
  usbBoot: '5',
  ethernetPhy: 'LAN8720',
};

export const findBoard = (id: TBoardId): IBuilderBoard =>
  BOARDS.find(board => board.id === id) ?? BOARDS[0];

export const findPreset = (id: TPresetId): IBuilderPreset =>
  PRESETS.find(preset => preset.id === id) ?? PRESETS[0];

export const isModuleAvailableForBoard = (id: TModuleId, boardId: TBoardId): boolean => {
  const module = MODULES.find(item => item.id === id);
  if (!module) return false;
  return module.boards === null || module.boards.includes(boardId);
};

export const getPresetModules = (preset: IBuilderPreset, boardId: TBoardId): TModuleId[] => {
  if (preset.isFull) {
    return MODULES.filter(module => isModuleAvailableForBoard(module.id, boardId)).map(module => module.id);
  }
  return preset.modules.filter(id => isModuleAvailableForBoard(id, boardId));
};

export const getMissingPresetModules = (preset: IBuilderPreset, boardId: TBoardId): TModuleId[] => {
  if (preset.isFull) return [];
  return preset.modules.filter(id => !isModuleAvailableForBoard(id, boardId));
};

export const isPresetAvailableForBoard = (preset: IBuilderPreset, boardId: TBoardId): boolean =>
  getMissingPresetModules(preset, boardId).length === 0;

export const estimateBuild = (modules: readonly TModuleId[]): IBuilderEstimate => {
  const selected = new Set(modules);
  return MODULES.reduce<IBuilderEstimate>(
    (total, module) => {
      if (!selected.has(module.id)) return total;
      return {
        flashKb: total.flashKb + module.flashKb,
        ramKb: total.ramKb + module.ramKb,
        littlefsKb: total.littlefsKb + module.littlefsKb,
      };
    },
    { flashKb: BASE_FLASH_KB, ramKb: BASE_RAM_KB, littlefsKb: BASE_LITTLEFS_KB },
  );
};
