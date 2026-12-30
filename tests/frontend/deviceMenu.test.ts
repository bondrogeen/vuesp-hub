import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createDeviceMenu } from '@/utils/deviceMenu.ts';

const t = (key: string) => key;

test('builds static menu groups with devices list, objects and logical', () => {
  const menu = createDeviceMenu(t);

  assert.deepEqual(menu.map(group => group.key), ['devices', 'services']);
  assert.equal(menu.some(group => group.key === 'overview'), false);

  const devices = menu.find(group => group.key === 'devices')!;
  assert.equal(devices.title, 'common.menuGroups.devices');
  assert.deepEqual(devices.items.map(item => item.path), ['/device/list/', '/device/objects/', '/logical/']);
  assert.deepEqual(devices.items.map(item => item.name), ['common.vuespDevices', 'objects.title', 'logical.title']);
  assert.equal(devices.items.every(item => item.children === undefined), true);

  assert.deepEqual(
    menu.find(group => group.key === 'services')?.items.map(item => item.path),
    ['/dashboard-preview/', '/voice/'],
  );
  const paths = menu.flatMap(group => group.items.map(item => item.path));
  assert.equal(paths.includes('/automations/'), false, '/automations/ must not be in the menu');

  for (const hidden of ['/modbus/', '/system/', '/cloud/']) {
    assert.equal(paths.includes(hidden), false, `${hidden} must be temporarily hidden from the menu`);
  }

  for (const removed of ['/device/informers/', '/device/raw/']) {
    assert.equal(paths.includes(removed), false, `${removed} must not be in the menu`);
  }
  assert.equal(paths.some(path => path?.startsWith('/device/phone/')), false);
  assert.equal(paths.some(path => path?.startsWith('/device/') && path !== '/device/list/' && path !== '/device/objects/'), false);
});
