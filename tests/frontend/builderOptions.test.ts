import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  BOARDS,
  MODULES,
  PRESETS,
  estimateBuild,
  findPreset,
  getPresetModules,
  isModuleAvailableForBoard,
  isPresetAvailableForBoard,
} from '@/pages/builder/options.ts';
import type { TBoardId, TModuleId, TPresetId } from '@/pages/builder/types.ts';

const ALL_BOARDS: TBoardId[] = ['esp32', 'esp32c3', 'esp32s3', 'esp8266', 'pico32'];

test('board module compatibility matches firmware requirements', () => {
  const availableFor = (moduleId: TModuleId): TBoardId[] =>
    ALL_BOARDS.filter(boardId => isModuleAvailableForBoard(moduleId, boardId));

  for (const moduleId of ['dashboard', 'discovery', 'script', 'storage', 'i2c'] as const) {
    assert.deepEqual(availableFor(moduleId), ALL_BOARDS, `${moduleId} must be available on every board`);
  }

  assert.deepEqual(availableFor('modbus'), ['esp32', 'esp32c3', 'esp32s3', 'pico32']);
  assert.deepEqual(availableFor('serial'), ['esp32', 'esp32s3', 'pico32']);
  assert.deepEqual(availableFor('ethernet'), ['esp32', 'pico32']);
  assert.deepEqual(availableFor('usb'), ['esp32s3']);
});

test('preset availability follows the selected board', () => {
  const isAvailable = (presetId: TPresetId, boardId: TBoardId): boolean =>
    isPresetAvailableForBoard(findPreset(presetId), boardId);

  for (const presetId of ['light', 'standard', 'standardI2c', 'full'] as const) {
    for (const boardId of ALL_BOARDS) {
      assert.equal(isAvailable(presetId, boardId), true, `${presetId} must be available on ${boardId}`);
    }
  }

  assert.equal(isAvailable('modbus', 'esp8266'), false);
  assert.equal(isAvailable('modbus', 'esp32c3'), true);
  assert.equal(isAvailable('modbusSerial', 'esp32'), true);
  assert.equal(isAvailable('modbusSerial', 'esp32c3'), false);
  assert.equal(isAvailable('modbusSerial', 'esp8266'), false);
  assert.equal(isAvailable('ethernet', 'esp32'), true);
  assert.equal(isAvailable('ethernet', 'pico32'), true);
  assert.equal(isAvailable('ethernet', 'esp32c3'), false);
  assert.equal(isAvailable('usb', 'esp32s3'), true);
  assert.equal(isAvailable('usb', 'esp32'), false);
});

test('full preset selects every module compatible with the board', () => {
  const full = findPreset('full');
  const forS3 = getPresetModules(full, 'esp32s3');
  const forEsp8266 = getPresetModules(full, 'esp8266');

  assert.deepEqual(
    forS3,
    ['dashboard', 'discovery', 'script', 'storage', 'i2c', 'modbus', 'serial', 'usb'],
  );
  assert.deepEqual(
    forEsp8266,
    ['dashboard', 'discovery', 'script', 'storage', 'i2c'],
  );
  assert.equal(forS3.includes('ethernet'), false);
  assert.ok(MODULES.length === 9);
});

test('build estimate grows with selected modules', () => {
  const base = estimateBuild([]);
  const standard = estimateBuild(getPresetModules(findPreset('standard'), 'esp32'));
  const full = estimateBuild(getPresetModules(findPreset('full'), 'esp32s3'));

  assert.ok(standard.flashKb > base.flashKb);
  assert.ok(standard.ramKb > base.ramKb);
  assert.ok(full.flashKb > standard.flashKb);
  assert.ok(full.ramKb > standard.ramKb);
  assert.equal(PRESETS.length, 8);
  assert.equal(BOARDS.length, 5);
});
