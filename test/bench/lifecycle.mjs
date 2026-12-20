import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

import {key, mobile, request} from '../request.mjs';

const common = JSON.parse(process.env.APPIUM_CAPS);
const pkg = 'dev.example.simcheck';
let path = '';
const call = (route, body, method) => request(path + route, body, method);
const app = (command) => call('/appium/device/' + command, {appId: pkg});
const activity = () => mobile(call, 'getCurrentActivity');
for (const [name, options] of Object.entries({
  seed: {noReset: true},
  keep: {noReset: true},
  clean: {noReset: false},
  full: {noReset: false, fullReset: true},
  deferred: {noReset: false, autoLaunch: false},
})) {
  const row = {name};
  const caps = {
    ...common,
    'appium:appPackage': pkg,
    'appium:appActivity': '.LifecycleActivity',
    'appium:appWaitActivity': '.Missing,*.LifecycleActivity',
    'appium:appWaitPackage': pkg,
    'appium:appWaitDuration': 10000,
  };
  for (const [k, v] of Object.entries(options)) {
    caps['appium:' + k] = v;
  }
  try {
    const session = await call('/session', {capabilities: {alwaysMatch: caps, firstMatch: [{}]}});
    path = '/session/' + session.sessionId;
    await call('/timeouts', {implicit: 4500});
    row.installed = await app('app_installed');
    row.state = await app('app_state');
    if (name !== 'deferred') {
      row.activity = await activity();
      const counter = '/element/' + (await call('/element', {using: 'accessibility id', value: 'Counter'}))[key];
      row.count = await call(counter + '/text');
      await call(counter + '/click', {});
      const deadline = Date.now() + 4500;
      do {
        row.next = await call(counter + '/text');
        if (row.next !== row.count) {
          break;
        }
        await wait(100);
      } while (Date.now() < deadline);
    }
    if (name === 'keep') {
      row.terminated = await app('terminate_app');
      row.stopped = await app('app_state');
      row.installedAfterStop = await app('app_installed');
      row.again = await app('terminate_app');
    }
    if (name === 'deferred' || name === 'keep') {
      await app('activate_app');
      const deadline = Date.now() + 15000;
      do {
        row.active = await app('app_state');
        row.after = await activity();
        if (row.active === 4 && row.after === '.MainActivity') {
          break;
        }
        await wait(200);
      } while (Date.now() < deadline);
    }
    assert.equal(row.installed, true);
    assert.equal(row.state, name === 'deferred' ? 1 : 4);
    if (name !== 'deferred') {
      assert.equal(row.activity, '.LifecycleActivity');
      assert.equal(row.count, name === 'keep' ? '1' : '0');
      assert.equal(row.next, name === 'keep' ? '2' : '1');
    }
    if (name === 'keep') {
      assert.equal(row.terminated, true);
      assert.equal(row.stopped, 1);
      assert.equal(row.installedAfterStop, true);
      assert.equal(row.again, false);
    }
    if (name === 'deferred' || name === 'keep') {
      assert.equal(row.active, 4);
      assert.equal(row.after, '.MainActivity');
    }
  } finally {
    console.log(JSON.stringify(row));
    if (path) {
      await call('', undefined, 'DELETE');
    }
    path = '';
  }
}
