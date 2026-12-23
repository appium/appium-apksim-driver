import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {test} from 'node:test';

import {NATIVE_CONTEXT, NATIVE_STRATEGIES} from '../../lib/constants.js';
import {ApkSimDriver} from '../../lib/driver.js';
import {appOptions} from '../../lib/launch.js';

const appPackage = 'dev.example.demo';
const apksimInstance = 'test';
const app = resolve('my app.apk');

for (const target of [{app: resolve("O'Brien $HOME & my app.apk")}, {appPackage}]) {
  test('launches ' + Object.keys(target)[0] + ' without wiping the instance', () => {
    const options = appOptions({...target, apksimInstance});
    assert.deepEqual(options, {...target, appActivity: undefined, profile: undefined});
  });
}
for (const invalid of [
  {app: 'relative.apk'},
  {app, apksimSensorPose: 'invalid'},
  {app, autoLaunch: false},
  {appPackage, fullReset: true},
  {appPackage: '--help'},
  {appPackage: '../app'},
  {appPackage, appActivity: '--fresh'},
  {appPackage, appActivity: 'other/.Main'},
  {},
]) {
  test('rejects invalid launch ' + JSON.stringify(invalid), () => {
    assert.throws(() => appOptions({apksimInstance, ...invalid}), {name: 'ApkSimArgumentError'});
  });
}

for (const [name, value] of Object.entries({autoLaunch: false, apksimNightMode: false, appWaitDuration: 0})) {
  test(`rejects ${name}=${value} when attaching to an existing instance`, async () => {
    const driver = new ApkSimDriver();
    await assert.rejects(
      driver.createSession({
        alwaysMatch: {
          platformName: 'Android',
          'appium:apksimInstance': apksimInstance,
          ['appium:' + name]: value,
        },
        firstMatch: [{}],
      }),
      {name: 'InvalidArgumentError', message: /managed session/},
    );
    assert.equal(driver.sessionId, null);
  });
}

test('reads the focused component without requesting the view hierarchy', async () => {
  const driver = new ApkSimDriver();
  const windows = [
    {id: 1, title: 'other/Other'},
    {id: 2, title: 'demo/demo.Main', activity: 'demo/.Main'},
  ];
  let focusedWindow = 2;
  driver.command = async (cmd) => {
    assert.equal(cmd, 'windows');
    return Buffer.from(JSON.stringify({windows, focusedWindow}));
  };
  assert.equal(await driver.getCurrentActivity(), '.Main');
  windows[1].title = 'demo/demo.ui.Detail';
  assert.equal(await driver.getCurrentActivity(), '.ui.Detail');
  windows[1].title = 'demo/demo2.Main';
  assert.equal(await driver.getCurrentActivity(), 'demo2.Main');
  focusedWindow = 1;
  assert.equal(await driver.getCurrentPackage(), 'other');
});

test('uses focused window for source, active element and lookup until settings change', async () => {
  const driver = new ApkSimDriver();
  const title = appPackage + '/.Main';
  const windows = ['dialog', 'behind'].map((text, i) => ({
    title,
    name: 'window' + i,
    focused: !i,
    root: {class: 'android.widget.Button', focused: true, text},
  }));
  driver.command = async (cmd) => {
    if (cmd === 'back') {
      windows.shift();
    } else {
      assert.ok(['windows', 'dump-views'].includes(cmd));
    }
    return Buffer.from(JSON.stringify({windows}));
  };
  assert.equal(await driver.getCurrentPackage(), appPackage);
  assert.equal(await driver.getCurrentActivity(), '.Main');
  const id = Object.values(await driver.active())[0];
  assert.equal(await driver.getText(id), 'dialog');
  const find = () => driver.findElOrEls('xpath', '//*[@text="behind"]', true);
  assert.equal((await find()).length, 0);
  assert.doesNotMatch(await driver.getPageSource(), /behind/);
  await assert.rejects(driver.updateSettings({enableMultiWindows: 'true'}));
  await driver.updateSettings({enableMultiWindows: true});
  assert.equal((await find()).length, 1);
  assert.match(await driver.getPageSource(), /behind/);
  await driver.back();
  await assert.rejects(driver.getText(id), {name: 'StaleElementReferenceError'});
});

for (const cls of ['android.widget.ListView', 'android.widget.GridView', 'androidx.recyclerview.widget.RecyclerView']) {
  test('rejects recycled ' + cls + ' row at the same path', async () => {
    const driver = new ApkSimDriver();
    const row = {class: 'android.widget.TextView', text: 'first'};
    const windows = [{root: {class: cls, children: [row]}}];
    driver.command = async () => Buffer.from(JSON.stringify({windows}));
    const id = Object.values(await driver.findElOrEls('class name', row.class, false))[0];
    row.text = 'next';
    await assert.rejects(driver.click(id), {name: 'StaleElementReferenceError'});
  });
}

test('web context requires a connected test WebView and restores native locators', async () => {
  const driver = new ApkSimDriver();
  driver.getCurrentPackage = async () => appPackage;
  const name = 'WEBVIEW_' + appPackage;
  assert.deepEqual(await driver.getContexts(), ['NATIVE_APP']);
  await assert.rejects(driver.setContext(name), {name: 'NoSuchContextError'});
  driver.bridge = {
    connected: true,
    env: {APKSIM_WEB_SOCKET: '', APKSIM_WEB_TOKEN: 'a-b-c-d-e'},
    close() {},
    run: async (script, args = []) => {
      assert.match(script.toString(), /querySelectorAll/);
      assert.equal(args[0], '#test');
      return [];
    },
  };
  await driver.setContext(name);
  assert.equal(await driver.getCurrentContext(), name);
  assert.deepEqual(await driver.findElements('css selector', '#test'), []);
  await assert.rejects(driver.findElement('css selector', '#test'), {name: 'NoSuchElementError'});
  await driver.setContext(null);
  assert.equal(await driver.getCurrentContext(), 'NATIVE_APP');
  assert.throws(() => driver.validateLocatorStrategy('css selector'));
});

test('native IDs distinguish bare Compose tags from fully qualified resources', async () => {
  const driver = new ApkSimDriver();
  const root = {
    class: 'Frame',
    children: [
      {class: 'Button', resourceId: 'send', text: 'tag'},
      {class: 'Button', resourceId: appPackage + ':id/send', text: 'resource'},
    ],
  };
  driver.command = async () => Buffer.from(JSON.stringify({windows: [{title: appPackage + '/.Main', root}]}));
  for (const [id, text] of [
    ['send', 'tag'],
    [appPackage + ':id/send', 'resource'],
  ]) {
    const [element] = Object.values(await driver.findElOrEls('id', id, false));
    assert.equal(await driver.getText(element), text);
  }
});

test('uses the APK for initial launch when appPackage is also supplied', () => {
  const appActivity = '.Detail';
  assert.deepEqual(appOptions({app, appPackage, apksimInstance, appActivity}), {
    app,
    appActivity,
    profile: undefined,
  });
});

test('matches focused package and activity, including aliases and alternatives', async () => {
  const driver = new ApkSimDriver();
  Object.assign(driver.opts, {appPackage, appActivity: '.Main', appWaitDuration: 0});
  driver.command = async (line) => {
    assert.equal(line, 'windows');
    return Buffer.from(JSON.stringify({focusedWindow: 1, windows: [{id: 1, title: appPackage + '/.Main'}]}));
  };
  for (const appWaitActivity of [
    undefined,
    appPackage + '.Main',
    '.Other, *.Main',
    'Main',
    appPackage + '/.Main',
    appPackage + '/' + appPackage + '.Main',
  ]) {
    Object.assign(driver.opts, {appWaitActivity});
    assert.equal(await driver.waitForActivity(), appPackage);
  }
  for (const [appWaitPackage, appWaitActivity] of [
    ['other', '*'],
    [appPackage, '.Other'],
  ]) {
    Object.assign(driver.opts, {appWaitPackage, appWaitActivity});
    await assert.rejects(driver.waitForActivity(), {
      name: 'TimeoutError',
      message: /Timed out waiting.*demo\/\.Main/,
    });
  }
});

test('matches a package list against the focused window, including a different launch package', async () => {
  const driver = new ApkSimDriver();
  Object.assign(driver.opts, {
    appPackage,
    appWaitPackage: `${appPackage}, dev.other`,
    appWaitActivity: '.Main',
    appWaitDuration: 0,
  });
  let title = 'dev.other/dev.other.Main';
  driver.command = async () => Buffer.from(JSON.stringify({windows: [{focused: true, title}]}));
  assert.equal(await driver.waitForActivity(), 'dev.other');

  driver.opts.appWaitActivity = 'Other, Main';
  assert.equal(await driver.waitForActivity(), 'dev.other');
  title = 'dev.other.extra/.Main';
  await assert.rejects(driver.waitForActivity(), {name: 'TimeoutError'});
  title = 'dev.other/dev.unrelated.Main';
  await assert.rejects(driver.waitForActivity(), {name: 'TimeoutError'});
});

test('expands relative activities against every wait package for application ID suffix builds', async () => {
  const driver = new ApkSimDriver();
  Object.assign(driver.opts, {
    appWaitPackage: 'com.example.app.debug, com.example.app',
    appWaitDuration: 0,
  });
  const title = 'com.example.app.debug/com.example.app.MainActivity';
  driver.command = async () => Buffer.from(JSON.stringify({windows: [{focused: true, title}]}));
  for (const pattern of ['.MainActivity', 'MainActivity', 'com.example.*Activity']) {
    driver.opts.appWaitActivity = pattern;
    assert.equal(await driver.waitForActivity(), 'com.example.app.debug');
  }
  driver.opts.appWaitPackage = 'com.example.app.debug';
  driver.opts.appWaitActivity = 'com.example.app.debug/com.example.app.MainActivity';
  assert.equal(await driver.waitForActivity(), 'com.example.app.debug');
  driver.opts.appWaitActivity = '.MainActivity';
  await assert.rejects(driver.waitForActivity(), {name: 'TimeoutError'});
});

test('does not prefix a fully qualified activity with another wait package', async () => {
  const driver = new ApkSimDriver();
  Object.assign(driver.opts, {
    appWaitPackage: 'com.example.app.debug, com.example.app',
    appWaitActivity: 'com.example.app.MainActivity',
    appWaitDuration: 0,
  });
  let title = 'com.example.app.debug/com.example.app.debug.com.example.app.MainActivity';
  driver.command = async () => Buffer.from(JSON.stringify({windows: [{focused: true, title}]}));
  await assert.rejects(driver.waitForActivity(), {name: 'TimeoutError'});
  title = 'com.example.app.debug/com.example.app.MainActivity';
  assert.equal(await driver.waitForActivity(), 'com.example.app.debug');
});

test('distinguishes missing and stopped packages and invalidates elements on termination', async () => {
  const driver = new ApkSimDriver();
  driver.packageName = appPackage;
  let running = true;
  driver.process = {
    path: '',
    display: undefined,
    pid: undefined,
    isInstalled: async (id) => id === appPackage,
    terminate: async () => {
      running = false;
    },
    restart: async () => {
      running = true;
    },
    stop: async () => {},
  };
  driver.command = async (line) => {
    assert.equal(line, 'ping');
    if (!running) {
      throw Object.assign(Error('stopped'), {code: 'ENOENT'});
    }
    return Buffer.from('pong');
  };
  const ping = driver.command;
  driver.command = async (line) =>
    line === 'dump-views' ? Buffer.from(JSON.stringify({windows: [{root: {class: 'Button', id: 'old'}}]})) : ping(line);
  const [old] = Object.values(await driver.findElOrEls('id', 'old', false));
  assert.equal(await driver.queryAppState('missing'), 0);
  await assert.rejects(driver.activateApp('missing'), /not installed/);
  assert.equal(await driver.terminateApp(appPackage), true);
  assert.equal(await driver.queryAppState(appPackage), 1);
  assert.equal(await driver.terminateApp(appPackage), false);
  await driver.activateApp(appPackage);
  assert.equal(await driver.queryAppState(appPackage), 4);
  await assert.rejects(driver.getText(old), {name: 'StaleElementReferenceError'});
  assert.notEqual(Object.values(await driver.findElOrEls('id', 'old', false))[0], old);
});

test('session teardown clears native references, cached views, logs and WebView context', async () => {
  const driver = new ApkSimDriver();
  const dump = Buffer.from(JSON.stringify({windows: [{root: {class: 'Button', id: 'old'}}]}));
  driver.command = async () => dump;
  const tree = await driver.tree();
  const [old] = Object.values(await driver.findElOrEls('id', 'old', false));
  driver.lastLogLines = ['previous session'];
  driver.getCurrentPackage = async () => appPackage;
  driver.bridge = {
    connected: true,
    env: {APKSIM_WEB_SOCKET: '', APKSIM_WEB_TOKEN: 'a-b-c-d-e'},
    close() {},
    run: async () => null,
  };
  await driver.setContext('WEBVIEW_' + appPackage);

  await driver.deleteSession();

  assert.equal(await driver.getCurrentContext(), NATIVE_CONTEXT);
  assert.deepEqual(driver.locatorStrategies, NATIVE_STRATEGIES);
  assert.equal(driver.lastLogLines, undefined);
  assert.equal(driver.bridge, undefined);
  assert.notEqual(await driver.tree(), tree);
  await assert.rejects(driver.getText(old), {name: 'StaleElementReferenceError'});
});

test('passes the activity and profile as separate arguments', () => {
  const options = appOptions({
    appPackage,
    apksimInstance,
    appActivity: '.Main$Nested',
    apksimProfile: 'tablet',
  });
  assert.deepEqual(options, {appPackage, appActivity: '.Main$Nested', profile: 'tablet'});
});

test('keeps references distinct when multiple windows share a title', async () => {
  const driver = new ApkSimDriver();
  const windows = ['front', 'behind'].map((text, id) => ({
    id,
    title: appPackage + '/.Main',
    focused: id === 0,
    root: {class: 'EditText', text, focused: true},
  }));
  driver.command = async () => Buffer.from(JSON.stringify({windows}));
  await driver.updateSettings({enableMultiWindows: true});
  const elements = await driver.findElOrEls('class name', 'EditText', true);
  assert.equal(elements.length, 2);
  assert.notDeepEqual(elements[0], elements[1]);
  const active = Object.values(await driver.active())[0];
  assert.equal(await driver.getText(active), 'front');
  windows.reverse();
  assert.equal(await driver.getText(active), 'front');
});

test('a replacement Compose tag invalidates the previous element at that path', async () => {
  const driver = new ApkSimDriver();
  const root = {class: 'Button', testTag: 'save'};
  driver.command = async () => Buffer.from(JSON.stringify({windows: [{root}]}));
  const [id] = Object.values(await driver.findElOrEls('id', 'save', false));
  root.testTag = 'delete';
  await assert.rejects(driver.getText(id), {name: 'StaleElementReferenceError'});
});

test('large result sets keep both new references and existing IDs usable', async () => {
  const driver = new ApkSimDriver();
  const children = Array.from({length: 1001}, (_, i) => ({class: 'Text', id: String(i), text: String(i)}));
  const dump = Buffer.from(JSON.stringify({windows: [{root: {class: 'List', children}}]}));
  driver.command = async () => dump;
  const existing = await driver.findElOrEls('id', '1000', false);
  const [list] = Object.values(await driver.findElOrEls('class name', 'List', false));
  const refs = await driver.findElOrEls('class name', 'Text', true);
  assert.equal(refs.length, children.length);
  assert.deepEqual(refs.at(-1), existing);
  for (const i of [0, 500, 1000]) {
    assert.equal(await driver.getText(Object.values(refs[i])[0]), String(i));
  }
  await assert.rejects(driver.getText(list), {name: 'StaleElementReferenceError'});
});

test('an unrelated window cannot invalidate a uniquely named window without an ID', async () => {
  const driver = new ApkSimDriver();
  const windows = [{name: 'editor', focused: true, root: {class: 'EditText', text: 'current'}}];
  driver.command = async () => Buffer.from(JSON.stringify({windows}));
  const [id] = Object.values(await driver.findElOrEls('class name', 'EditText', false));
  windows.push({name: 'overlay', focused: false, root: {class: 'Text', text: 'background'}});
  assert.equal(await driver.getText(id), 'current');
});

for (const byId of [true, false]) {
  test('window metadata and source use the same focus ' + (byId ? 'ID' : 'flag'), async () => {
    const driver = new ApkSimDriver();
    const windows = ['first', 'second'].map((name, id) => ({
      ...(byId ? {id} : {focused: id === 1}),
      title: name + '/.Main',
      root: {class: 'Text', text: name},
    }));
    const dump = {windows, ...(byId ? {focusedWindow: 0} : {})};
    driver.command = async () => Buffer.from(JSON.stringify(dump));
    const expected = byId ? 'first' : 'second';
    assert.equal(await driver.getCurrentPackage(), expected);
    assert.ok((await driver.getPageSource()).includes('text="' + expected + '"'));
  });
}

test('native Ruby activity and package helpers use the focused window', async () => {
  const driver = new ApkSimDriver();
  driver.command = async () => Buffer.from(JSON.stringify({windows: [{focused: true, title: 'demo/demo.Main'}]}));
  for (const prefix of ['mobile:', 'mobile: ']) {
    assert.equal(await driver.execute(prefix + 'getCurrentActivity', [{}]), '.Main');
    assert.equal(await driver.execute(prefix + 'getCurrentPackage', [{}]), 'demo');
  }
  await assert.rejects(driver.execute('mobile: unknown'), {name: 'UnsupportedOperationError'});
  await assert.rejects(driver.execute('return true'), {name: 'NotImplementedError'});
});

test('session cleanup failure preserves the original startup error', async () => {
  const driver = new ApkSimDriver();
  const remove = driver.deleteSession.bind(driver);
  driver.deleteSession = async (id) => {
    await remove(id);
    throw new Error('secondary cleanup failure');
  };
  await assert.rejects(
    driver.createSession({
      alwaysMatch: {platformName: 'Android', 'appium:apksimInstance': apksimInstance, 'appium:autoLaunch': false},
      firstMatch: [{}],
    }),
    {name: 'InvalidArgumentError', message: /managed session/},
  );
  assert.equal(driver.sessionId, null);
});

test('activity waits accept only simple wildcards and reject invalid patterns before polling', async () => {
  const driver = new ApkSimDriver();
  Object.assign(driver.opts, {appPackage, appWaitDuration: 0});
  driver.command = async () => assert.fail('unexpected poll');
  for (const value of ['{Main,Other}', 'a'.repeat(4097)]) {
    driver.opts.appWaitActivity = value;
    await assert.rejects(driver.waitForActivity(), {name: 'InvalidArgumentError'});
  }
  driver.command = async () =>
    Buffer.from(JSON.stringify({windows: [{focused: true, title: appPackage + '/.MainActivity'}]}));
  driver.opts.appWaitActivity = '.M*in*ity';
  assert.equal(await driver.waitForActivity(), appPackage);
  driver.opts.appWaitActivity = '.MainAct*Activity';
  await assert.rejects(driver.waitForActivity(), {name: 'TimeoutError'});
});
