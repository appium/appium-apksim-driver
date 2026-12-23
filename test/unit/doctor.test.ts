import assert from 'node:assert/strict';
import {test} from 'node:test';

import {ApkSim} from '@appium/apksim';

import {apkSimCheck} from '../../lib/doctor.js';

test('Doctor checks the configured Android CLI and reports the ApkSim version', async (t) => {
  const original = process.env.ANDROID_CLI;
  t.after(() => {
    if (original === undefined) {
      delete process.env.ANDROID_CLI;
    } else {
      process.env.ANDROID_CLI = original;
    }
  });
  process.env.ANDROID_CLI = '/custom/android';
  const create = t.mock.method(ApkSim, 'create', async () => ({getVersion: async () => '1.2.3'}));
  const result = await apkSimCheck.diagnose();
  assert.equal(create.mock.calls[0].arguments[0]?.androidCli, '/custom/android');
  assert.equal(result.ok, true);
  assert.match(result.message, /1\.2\.3/);
});

test('Doctor reports unsupported hosts and suggests supported alternatives', async (t) => {
  t.mock.method(ApkSim, 'isSupportedPlatform', () => false);
  const result = await apkSimCheck.diagnose();
  assert.equal(result.ok, false);
  assert.match(result.message, /Unsupported apksim host/);
  assert.match(await apkSimCheck.fix(), /WSL 2/);
});

test('Doctor reports CLI failures as required manual fixes', async (t) => {
  t.mock.method(ApkSim, 'isSupportedPlatform', () => true);
  t.mock.method(ApkSim, 'create', async () => {
    throw new Error('Android CLI unavailable');
  });
  const result = await apkSimCheck.diagnose();
  assert.equal(result.ok, false);
  assert.match(result.message, /Android CLI unavailable/);
  assert.equal(result.optional, false);
  assert.equal(apkSimCheck.isOptional(), false);
  assert.equal(apkSimCheck.hasAutofix(), false);
  assert.match(await apkSimCheck.fix(), /ANDROID_CLI.*PATH/);
});

test('Doctor rejects an empty ApkSim version', async (t) => {
  t.mock.method(ApkSim, 'create', async () => ({getVersion: async () => ''}));
  assert.equal((await apkSimCheck.diagnose()).ok, false);
});
