export type TBoardId = 'esp32' | 'esp32c3' | 'esp32s3' | 'esp8266' | 'pico32';

export type TFirmwareVersion = '7.2.0' | '7.1.3';

export type TVersionKey = 'current' | 'previous';

export type TPresetId =
  | 'light'
  | 'standard'
  | 'standardI2c'
  | 'modbus'
  | 'modbusSerial'
  | 'ethernet'
  | 'usb'
  | 'full';

export type TModuleId =
  | 'dashboard'
  | 'discovery'
  | 'script'
  | 'storage'
  | 'i2c'
  | 'modbus'
  | 'serial'
  | 'ethernet'
  | 'usb';

export type TModuleCategory = 'web' | 'network' | 'script' | 'integration';

export type TScriptProfile = 'basic' | 'standard' | 'pro';

export type TBoardTag = 'wifi' | 'ble' | 'i2c' | 'serial' | 'ethernet' | 'usb' | 'modbus';

export type TLocaleCode = 'ru' | 'en';

export interface IBuilderBoard {
  id: TBoardId;
  configBoard: string;
  flashKb: number;
  tags: readonly TBoardTag[];
}

export interface IBuilderVersion {
  version: TFirmwareVersion;
  key: TVersionKey;
}

export interface IBuilderPreset {
  id: TPresetId;
  modules: readonly TModuleId[];
  isFull?: boolean;
}

export interface IBuilderModule {
  id: TModuleId;
  category: TModuleCategory;
  boards: readonly TBoardId[] | null;
  flashKb: number;
  ramKb: number;
  littlefsKb: number;
}

export interface IBuilderEstimate {
  flashKb: number;
  ramKb: number;
  littlefsKb: number;
}

export interface IBuilderAdvancedFields {
  serialRx: string;
  serialTx: string;
  usbTx: string;
  usbRx: string;
  usbEn: string;
  usbBoot: string;
  ethernetPhy: string;
}

export interface IBuilderSelectOption {
  name: string;
  value: string;
}
