import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import VuespStruct from 'vuesp-struct';

import { DeviceProtocol, parseProtocolDefinition } from '@server/modules/devices/domain/protocols/deviceProtocol.ts';

const vuesp67 = JSON.parse(
  readFileSync(new URL('../fixtures/vuesp-6.7.2-default.json', import.meta.url), 'utf8'),
) as { struct: Record<string, unknown> };

const definition = {
  enums: {
    KEY: { INFO: 0, CUSTOM: 1 },
    CMD: { SET: 2 },
    PORT: { NONE: 0, INPUT: 1 },
  },
  structs: {
    Info: [
      { name: 'key', type: 'uint8_t' },
      { name: 'id', type: 'uint32_t' },
      { name: 'firmware', type: 'uint8_t', dimensions: [3] },
    ],
    Custom: [
      { name: 'key', type: 'uint8_t' },
      { name: 'value', type: 'uint16_t' },
    ],
  },
};

test('device protocol preserves declared command and state encoding', () => {
  const protocol = new DeviceProtocol();
  protocol.initialize(definition);

  const encoded = protocol.encode('CUSTOM', { value: 513 });
  assert.ok(encoded instanceof ArrayBuffer);
  assert.deepEqual(protocol.decode(encoded), {
    key: 'CUSTOM',
    object: { key: 1, value: 513 },
  });
});

test('device protocol rejects undeclared commands', () => {
  const protocol = new DeviceProtocol();
  protocol.initialize(definition);
  assert.throws(() => protocol.encode('UNDECLARED', { value: 1 }), /неизвестный ключ/);
});

test('device protocol rejects malformed device-provided definitions', () => {
  assert.throws(
    () => parseProtocolDefinition({ enums: { KEY: { INFO: 0 } }, structs: { Info: [{ name: 'key' }] } }),
    /struct Info is invalid/,
  );
  assert.throws(() => parseProtocolDefinition({ structs: {} }), /enums must be an object/);
  assert.throws(() => parseProtocolDefinition({ enums: { CMD: { SET: 2 } }, structs: {} }), /KEY enum is required/);
});

test('device protocol decodes a declared state key and exposes protocol enums', () => {
  const encoder = new VuespStruct();
  encoder.init(definition);
  const frame = encoder.set('CUSTOM', { value: 42 });
  assert.ok(frame);

  const protocol = new DeviceProtocol();
  protocol.initialize(definition);
  assert.deepEqual(protocol.decode(frame), {
    key: 'CUSTOM',
    object: { key: 1, value: 42 },
  });
  assert.equal(protocol.enums.PORT.INPUT, 1);
  assert.equal(protocol.enums.CMD.SET, 2);
});

test('device protocol rejects an unsupported protocol version', () => {
  assert.throws(
    () => parseProtocolDefinition({ protocolVersion: 3, enums: { KEY: { INFO: 0 } }, structs: {} }),
    /Unsupported device protocol version/,
  );
  assert.equal(
    parseProtocolDefinition({ protocolVersion: 2, enums: { KEY: { INFO: 0 } }, structs: {} }).protocolVersion,
    2,
  );
});

test('dashboard schema version is validated before tiles are used', async () => {
  const { parseDashboard } = await import('@server/modules/devices/domain/dashboard.ts');
  assert.equal(parseDashboard({ dashboard: [], schemaVersion: 1 })?.length, 0);
  assert.equal(parseDashboard({ dashboard: [], schemaVersion: 2 }), null);
  assert.equal(parseDashboard({ dashboard: [] })?.length, 0);
});

test('dashboard schema v2 reads tiles and drops tabs and tab fields', async () => {
  const { parseDashboard } = await import('@server/modules/devices/domain/dashboard.ts');
  const items = parseDashboard({
    schemaVersion: 2,
    activeTab: 'main',
    tabs: [{ id: 'main', name: 'Main' }],
    tiles: [
      { id: 'device.status1', tab: 'main', name: 'charge', type: 'info', args: ['device.status1'] },
      { id: 'device.status1', tab: 'main', name: 'discharge', type: 'info', args: ['device.status1'] },
      { id: 'device.status2', tab: 'main', name: 'voltage', type: 'info', args: ['device.status2'] },
    ],
  });
  assert.equal(items?.length, 3);
  assert.deepEqual(items?.map(item => item.id), ['device.status1', 'device.status1', 'device.status2']);
  assert.ok(items?.every(item => !('tab' in item)));
  assert.equal(parseDashboard({ schemaVersion: 2 }), null);
  assert.equal(parseDashboard({ schemaVersion: 2, tiles: 'nope' }), null);
});

test('dashboard keeps all tiles when ids are duplicated', async () => {
  const { parseDashboard } = await import('@server/modules/devices/domain/dashboard.ts');
  const items = parseDashboard([
    { id: 'device.status3', name: 'charge', type: 'info', args: ['device.status3'] },
    { id: 'device.status3', name: 'discharge', type: 'info', args: ['device.status3'] },
    { id: 'device.status4', name: 'voltage', type: 'info', args: ['device.status4'] },
  ]);
  assert.equal(items?.length, 3);
  assert.deepEqual(items?.map(item => item.id), ['device.status3', 'device.status3', 'device.status4']);
  assert.deepEqual(items?.map(item => item.name), ['charge', 'discharge', 'voltage']);
});

test('accepts the full parseProtocol shape from default.json', () => {
  const full = {
    protocol: 2,
    enums: definition.enums,
    flagGroups: [],
    descriptions: {},
    structs: Object.fromEntries(
      Object.entries(definition.structs).map(([name, fields]) => [name, { size: 16, fields }]),
    ),
  };
  const parsed = parseProtocolDefinition(full);
  assert.deepEqual(parsed.structs.Custom, definition.structs.Custom);

  const protocol = new DeviceProtocol();
  protocol.initialize(full);
  const encoded = protocol.encode('CUSTOM', { value: 7 });
  assert.ok(encoded instanceof ArrayBuffer);
  assert.deepEqual(protocol.decode(encoded), { key: 'CUSTOM', object: { key: 1, value: 7 } });
});

test('rejects a newer protocol field from default.json', () => {
  assert.throws(
    () => parseProtocolDefinition({ protocol: 3, enums: definition.enums, structs: definition.structs }),
    /Unsupported device protocol version: 3/,
  );
});

test('parses the Vuesp 6.7.2 manifest and exposes the current protocol keys', () => {
  const protocol = new DeviceProtocol();
  protocol.initialize(vuesp67.struct);

  assert.equal(protocol.enums.KEY.SERIALPORT, 20);
  assert.equal(protocol.enums.KEY.MODBUSBANK, 21);
  assert.equal(protocol.enums.CMD.WRITE, 7);

  const parsed = parseProtocolDefinition(vuesp67.struct);
  assert.ok(parsed.structs.SerialPort?.some(field => field.name === 'rx'));
  assert.ok(parsed.structs.ModbusBank?.some(field => field.name === 'cells'));
  assert.ok(parsed.structs.ModbusPoint?.some(field => field.name === 'local'));
  assert.ok(!parsed.structs.ModbusProfile?.some(field => field.name === 'vars'));
  assert.ok(parsed.structs.Settings?.some(field => field.name === 'ethEnabled'));
  assert.ok(parsed.structs.Info?.some(field => field.name === 'ethernet'));
});

test('round-trips Vuesp 6.7.2 frames for the new protocol keys', () => {
  const protocol = new DeviceProtocol();
  protocol.initialize(vuesp67.struct);

  // A request frame carries only the message key; full structs are replies.
  const info = protocol.encode('INFO');
  assert.ok(info instanceof ArrayBuffer);
  assert.equal(info.byteLength, 1);

  const bank = protocol.encode('MODBUSBANK', {
    command: 6,
    start: 100,
    count: 2,
    quality: 1,
    cells: Array.from({ length: 16 }, (_, index) => index + 1),
  });
  assert.ok(bank instanceof ArrayBuffer);
  const decoded = protocol.decode(bank);
  assert.equal(decoded?.key, 'MODBUSBANK');
  assert.equal(decoded?.object.start, 100);
  assert.equal(decoded?.object.count, 2);
  assert.deepEqual((decoded?.object.cells as number[]).slice(0, 2), [1, 2]);

  const serial = protocol.encode('SERIALPORT', {
    command: 1,
    enabled: 1,
    baud: 115200,
    rx: new Array(128).fill(0),
    tx: new Array(128).fill(0),
  });
  assert.ok(serial instanceof ArrayBuffer);
  const serialDecoded = protocol.decode(serial);
  assert.equal(serialDecoded?.key, 'SERIALPORT');
  assert.equal(serialDecoded?.object.baud, 115200);
});
