import assert from 'node:assert/strict';
import { test } from 'node:test';
import pkg from '../../package.json';

import { APP_VERSION } from '@server/shared/version.ts';

test('APP_VERSION defaults to package.json version with env override', () => {
  assert.equal(APP_VERSION, process.env.VUESP_VERSION?.trim() || pkg.version);
});
