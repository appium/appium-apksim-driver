// Share the workload across drivers. Only capabilities select the backend.
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

import {request, key} from '../request.mjs';

const serials = process.env.ANDROID_SERIALS?.split(',');

export async function open(index, app) {
  const pkg = app === process.env.CALENDAR ? 'org.fossify.calendar' : 'org.fossify.filemanager';
  // Fossify exposes its launcher through a color alias. UA2 cannot always
  // infer that component from the APK manifest.
  const launcher =
    app === process.env.APKSIM_APP
      ? {}
      : {
          'appium:appPackage': pkg,
          'appium:appActivity': '.activities.SplashActivity.Green',
          'appium:appWaitActivity': '.activities.MainActivity',
        };
  const target = serials
    ? {
        ...launcher,
        'appium:automationName': 'UiAutomator2',
        'appium:udid': serials[index],
        'appium:systemPort': 8300 + index,
        'appium:settings[disableIdLocatorAutocompletion]': true,
        'appium:settings[waitForIdleTimeout]': 0,
      }
    : {
        'appium:automationName': 'ApkSim',
        'appium:apksimWindow': process.env.APKSIM_WINDOW === '1',
        'appium:apksimInstance': 'quality-' + process.pid + '-' + index,
        'appium:apksimProfile': 'phone-bars',
      };
  if (serials) {
    assert(serials[index], 'Missing emulator serial');
  }
  const alwaysMatch = {platformName: 'Android', 'appium:app': app, 'appium:noReset': false, ...target};
  const {sessionId} = await request('/session', {capabilities: {alwaysMatch, firstMatch: [{}]}});
  const cmd = (path, body, method) => request('/session/' + sessionId + path, body, method);
  const find = async (value, using = 'id') => '/element/' + (await cmd('/element', {using, value}))[key];
  const close = () => cmd('', undefined, 'DELETE');
  return {cmd, find, close};
}

export async function until(read, expected) {
  const deadline = performance.now() + 10000;
  let value;
  do {
    value = await read();
    if (value === expected) {
      return;
    }
    await wait(50);
  } while (performance.now() < deadline);
  assert.equal(value, expected);
}
