import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {errors} from 'appium/driver.js';

import {ApkSimDriver} from '../../lib/driver.js';
import {appOptions} from '../../lib/launch.js';
import {windowProbe} from '../../lib/poll.js';
import {snapshot} from '../../lib/source.js';

function simulator(responses: Record<string, unknown> = {}) {
  const driver = new ApkSimDriver();
  const commands: string[] = [];
  driver.command = async (line) => {
    commands.push(line);
    const response = responses[line];
    return Buffer.from(typeof response === 'string' ? response : JSON.stringify(response ?? {}));
  };
  return {driver, commands};
}

test('passes only built-in device profiles to the launcher', () => {
  const opts = {apksimInstance: 'demo', appPackage: 'dev.test'};
  assert.deepEqual(appOptions({...opts, apksimProfile: 'tablet'}).profile, 'tablet');
  assert.throws(() => appOptions({...opts, apksimProfile: '../user.json'}));
});

test('IME hide uses Escape only while requested and never sends Back', async () => {
  const ime = {imeRequestedVisible: true};
  const {driver, commands} = simulator({'input ime': ime});
  const hide = driver.hideKeyboard();
  setTimeout(() => {
    ime.imeRequestedVisible = false;
  }, 5);
  await hide;
  await driver.hideKeyboard();
  assert.deepEqual(
    commands.filter((line) => line !== 'input ime'),
    ['input key ESCAPE'],
  );
});

for (const hidesOnTab of [true, false]) {
  test('IME still visible after Escape, Tab ' + (hidesOnTab ? 'dismisses it' : 'fails'), async () => {
    const {driver, commands} = simulator();
    driver.isKeyboardShown = async () => !hidesOnTab || !commands.includes('input key TAB');
    const hide = driver.execute('mobile: hideKeyboard');
    if (hidesOnTab) {
      await hide;
    } else {
      await assert.rejects(hide, {name: 'UnsupportedOperationError'});
    }
    assert.deepEqual(commands, ['input key ESCAPE', 'input key TAB']);
  });
}

for (const [target, angle] of [
  ['LANDSCAPE', 90],
  ['PORTRAIT', 0],
] as const) {
  test(`rotates to ${target} using one display read before and one after`, async () => {
    const portrait = {width: 400, height: 800, rotation: 0};
    const landscape = {width: 800, height: 400, rotation: 90};
    const replies = {display: angle ? portrait : landscape};
    const {driver, commands} = simulator(replies);
    driver.waitForWindow = async () => {
      replies.display = angle ? landscape : portrait;
    };
    await driver.setOrientation(target);
    assert.deepEqual(commands, ['display', 'rotate ' + angle, 'display']);
    commands.length = 0;
    await driver.setOrientation(target);
    assert.deepEqual(commands, ['display']);
  });
}

test('reports a profile that ignored rotation', async () => {
  const {driver} = simulator({
    display: {width: 400, height: 800, rotation: 0},
    'dump-views': {windows: [{hasWindowFocus: true, root: {class: 'TextView'}}]},
  });
  await assert.rejects(driver.setOrientation('landscape'), {name: 'UnsupportedOperationError'});
});

test('rejects unsupported geometry before issuing a command', async () => {
  const {driver, commands} = simulator();
  await assert.rejects(driver.setWindowRect(2, 0, 500, 600));
  await assert.rejects(driver.setOrientation('diagonal'));
  assert.deepEqual(commands, []);
});

test('logcat returns new entries and rejects unknown types', async () => {
  const replies = {'logcat -t 500': 'first\nsecond\n'};
  const {driver} = simulator(replies);
  assert.equal((await driver.getLog('logcat')).length, 2);
  replies['logcat -t 500'] = 'second\nthird\n';
  assert.deepEqual(
    (await driver.getLog('logcat')).map((row) => row.message),
    ['third'],
  );
  await assert.rejects(driver.getLog('syslog'));
});

test('XPath 2 functions match the original elements and list overflow is scrollable', async () => {
  const {driver} = simulator();
  driver.tree = async () =>
    snapshot({
      windows: [
        {
          root: {
            class: 'android.widget.ListView',
            bounds: [0, 0, 100, 90],
            children: [{class: 'android.widget.TextView', text: 'Sample', bounds: [0, 70, 100, 100]}],
          },
        },
      ],
    });
  for (const query of ['//*[matches(@text,"^Sam")]', '//*[ends-with(@text,"ple")]', '//*[@scrollable="true"]']) {
    assert.equal((await driver.findElOrEls('xpath', query, true)).length, 1);
  }
});

test('validates a complete multi-tap sequence before interacting', async () => {
  const {driver, commands} = simulator();
  driver.tree = async () => snapshot({windows: [{root: {class: 'Button', bounds: [5, 10, 25, 30]}}]});
  const origin = await driver.findElOrEls('class name', 'Button', false);
  assert.deepEqual(await driver.findElOrEls('class name', 'Button', false), origin);
  const tap = [
    {type: 'pointerMove', origin, x: -1, y: 2},
    {type: 'pointerDown', button: 0},
    {type: 'pointerUp', button: 0},
  ];
  const actions = [...tap, {type: 'pause', duration: 0}, ...tap];
  const source = {type: 'pointer', parameters: {pointerType: 'touch'}, actions};
  const secondMove = tap.length + 1;
  const invalidSequences = [
    actions.slice(0, -1),
    ...[{x: false}, {y: null}, {duration: null}].map((invalid) =>
      actions.with(secondMove, {...tap[0], ...invalid} as never),
    ),
  ];
  for (const sequence of invalidSequences) {
    await assert.rejects(driver.performActions([{...source, actions: sequence}]), {
      name: 'InvalidArgumentError',
    });
  }
  assert.equal(commands.length, 0);
  await driver.performActions([source]);
  assert.deepEqual(commands, ['input tap 14 22', 'input tap 14 22']);
});

test('a lost tap reply stops the sequence without retrying or sending the next tap', async () => {
  const driver = new ApkSimDriver();
  const commands: string[] = [];
  const disconnected = Object.assign(new Error('lost reply'), {code: 'ECONNRESET'});
  driver.command = async (line) => {
    commands.push(line);
    throw disconnected;
  };
  const tap = [
    {type: 'pointerMove', x: 10, y: 20},
    {type: 'pointerDown', button: 0},
    {type: 'pointerUp', button: 0},
  ];
  const source = {type: 'pointer', parameters: {pointerType: 'touch'}, actions: [...tap, ...tap]};
  await assert.rejects(driver.performActions([source]), disconnected);
  assert.deepEqual(commands, ['input tap 10 20']);
});

test('only the active dialog can be accepted', async () => {
  const {driver, commands} = simulator();
  const root = {
    class: 'Frame',
    children: [
      {class: 'Text', resourceId: 'android:id/alertTitle', text: 'Confirm'},
      {class: 'Button', resourceId: 'android:id/button1', enabled: true, bounds: [0, 0, 80, 40]},
    ],
  };
  let dumps = 0;
  driver.tree = async () => {
    dumps++;
    return snapshot({windows: [{name: 'dialog', root}]});
  };
  assert.equal(await driver.getAlertText(), 'Confirm');
  await driver.postAcceptAlert();
  assert.equal(dumps, 2);
  assert.deepEqual(commands, ['input tap 40 20']);
  driver.tree = async () =>
    snapshot(
      {
        windows: [
          {name: 'dialog', root},
          {name: 'top', focused: true, root: {class: 'Frame'}},
        ],
      },
      true,
    );
  await assert.rejects(driver.postAcceptAlert(), {name: 'NoAlertOpenError'});
});

test('attached sessions cannot stop the caller application', async () => {
  const {driver, commands} = simulator();
  await assert.rejects(driver.terminateApp('demo'), {name: 'UnsupportedOperationError'});
  assert.deepEqual(commands, []);
});

test('logcat preserves new lines when the last message repeats', async () => {
  const replies = {'logcat -t 500': 'one\ntwo\n'};
  const {driver} = simulator(replies);
  await driver.getLog('logcat');
  replies['logcat -t 500'] = 'one\ntwo\nthree\ntwo\n';
  const read = async () => (await driver.getLog('logcat')).map((row) => row.message);
  assert.deepEqual(await read(), ['three', 'two']);
  assert.deepEqual(await read(), []);
  replies['logcat -t 500'] = 'three\ntwo\ntwo\nfour  \n';
  assert.deepEqual(await read(), ['two', 'four  ']);
});

test('configuration waits accept a focused leaf window', async () => {
  const {driver, commands} = simulator({
    'dump-views': {windows: [{hasWindowFocus: true, root: {class: 'TextView'}}]},
  });
  await driver.waitForWindow();
  assert.deepEqual(commands, ['dump-views']);
});

test('configuration waits ignore background roots until the focused window has a root', async () => {
  const driver = new ApkSimDriver();
  let reads = 0;
  driver.command = async () => {
    const root = {class: 'Frame'};
    const windows = [
      {id: 1, root},
      {id: 2, root: ++reads === 3 ? root : null},
    ];
    return Buffer.from(JSON.stringify({focusedWindow: 2, windows}));
  };
  await driver.waitForWindow();
  assert.equal(reads, 3);
});

test('window probes back off only for repeated identical misses and resume on change', async () => {
  const replies = [...Array<string>(10).fill('a'), 'b', 'ready'];
  const checked: string[] = [];
  const probe = windowProbe(
    async () => Buffer.from(replies.shift() ?? assert.fail('unexpected probe')),
    (dump) => {
      checked.push(dump.toString());
      return dump.toString() === 'ready';
    },
    5000,
  );
  for (let i = 0; i < 11; i++) {
    assert.equal(await probe(), false);
  }
  assert.equal(replies.length, 2);
  assert.equal(await probe(), false);
  assert.equal(await probe(), true);
  assert.deepEqual(checked, ['a', 'b', 'ready']);
});

test('window probes still check the final response at expiry', async () => {
  let reads = 0;
  const probe = windowProbe(
    async () => Buffer.from(++reads === 11 ? 'ready' : 'waiting'),
    (dump) => dump.toString() === 'ready',
    0,
  );
  for (let i = 0; i < 10; i++) {
    assert.equal(await probe(), false);
  }
  assert.equal(await probe(), true);
});

test('switching back to native does not require the closed app to answer', async () => {
  const driver = new ApkSimDriver();
  driver.context = 'WEBVIEW_demo';
  driver.bridge = {
    connected: true,
    env: {APKSIM_WEB_SOCKET: '', APKSIM_WEB_TOKEN: 'a-b-c-d-e'},
    close() {},
    run: async () => null,
  };
  driver.getCurrentPackage = async () => {
    throw Error('App closed');
  };
  await driver.setContext(null);
  assert.equal(await driver.getCurrentContext(), 'NATIVE_APP');
});

test('WebView-only runners still reject native context switches', async () => {
  const driver = new ApkSimDriver();
  driver.context = 'WEBVIEW_demo';
  Object.assign(driver.opts, {apksimWebViewRunner: true});
  await assert.rejects(driver.setContext(null), {name: 'NoSuchContextError'});
  assert.equal(await driver.getCurrentContext(), 'WEBVIEW_demo');
});

for (const source of [
  {type: 'key'},
  {type: 'pointer', parameters: {pointerType: 'touch'}, actions: [null]},
  {type: 'wheel', actions: [{type: 'pause', duration: 0}]},
  {type: 'pointer', parameters: {pointerType: 'mouse'}, actions: [{type: 'pause'}]},
]) {
  test('rejects malformed or unsupported actions before input: ' + JSON.stringify(source), async () => {
    const {driver, commands} = simulator();
    await assert.rejects(driver.performActions([source as never]), {name: 'InvalidArgumentError'});
    assert.deepEqual(commands, []);
  });
}

for (const source of [
  {
    type: 'key',
    actions: [
      {type: 'keyDown', value: 'a'},
      {type: 'keyUp', value: 'a'},
    ],
  },
  {
    type: 'pointer',
    parameters: {pointerType: 'touch'},
    actions: [
      {type: 'pointerMove', x: 10, y: 20},
      {type: 'pointerDown', button: 0},
      {type: 'pointerUp', button: 0},
    ],
  },
]) {
  test('never forwards WebView ' + source.type + ' actions to native input', async () => {
    const {driver, commands} = simulator();
    driver.context = 'WEBVIEW_demo';
    await assert.rejects(driver.performActions([source]), {name: 'UnsupportedOperationError'});
    assert.deepEqual(commands, []);
  });
}

for (const delay of [0, 5]) {
  test('shares a snapshot across swipe endpoints with initial delay ' + delay, async () => {
    const {driver, commands} = simulator({
      'dump-views': {
        windows: [
          {
            root: {
              class: 'List',
              children: ['from', 'to'].map((id, i) => ({
                class: 'Button',
                id,
                bounds: [0, 40 * i, 20, 40 * i + 20],
              })),
            },
          },
        ],
      },
    });
    const [from, to] = await driver.findElOrEls('class name', 'Button', true);
    commands.length = 0;
    await driver.performActions([
      {
        type: 'pointer',
        parameters: {pointerType: 'touch'},
        actions: [
          {type: 'pointerMove', origin: from, duration: delay},
          {type: 'pointerDown', button: 0},
          {type: 'pointerMove', origin: to, duration: 100},
          {type: 'pointerUp', button: 0},
        ],
      },
    ]);
    const reads = delay ? ['dump-views', 'dump-views'] : ['dump-views'];
    assert.deepEqual(commands, [...reads, 'input swipe 10 10 10 50 100']);
  });
}

test('rechecks the origin after the initial move duration, before touching the screen', async () => {
  const {driver, commands} = simulator();
  const button = {class: 'Button', id: 'save', bounds: [0, 0, 20, 20]};
  driver.tree = async () => snapshot({windows: [{root: button}]});
  const origin = await driver.findElOrEls('id', 'save', false);
  setTimeout(() => {
    button.bounds = [30, 40, 50, 60];
  }, 0);
  await driver.performActions([
    {
      type: 'pointer',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', origin, duration: 10, x: 0, y: 0},
        {type: 'pointerDown', button: 0},
        {type: 'pointerUp', button: 0},
      ],
    },
  ]);
  assert.deepEqual(commands, ['input tap 40 50']);
});

for (const change of ['moved', 'replaced']) {
  test('rechecks a ' + change + ' element before the next tap in one action sequence', async () => {
    const {driver, commands} = simulator();
    let reads = 0;
    driver.tree = async () => {
      reads++;
      return snapshot({
        windows: [
          {
            root: {
              class: 'Button',
              id: commands.length && change === 'replaced' ? 'delete' : 'save',
              bounds: commands.length ? [30, 40, 50, 60] : [0, 0, 20, 20],
            },
          },
        ],
      });
    };
    const origin = await driver.findElOrEls('id', 'save', false);
    reads = 0;
    const tap = [
      {type: 'pointerMove', origin, x: 0, y: 0},
      {type: 'pointerDown', button: 0},
      {type: 'pointerUp', button: 0},
    ];
    const result = driver.performActions([
      {type: 'pointer', parameters: {pointerType: 'touch'}, actions: [...tap, ...tap]},
    ]);
    if (change === 'replaced') {
      await assert.rejects(result, {name: 'StaleElementReferenceError'});
      assert.deepEqual(commands, ['input tap 10 10']);
    } else {
      await result;
      assert.deepEqual(commands, ['input tap 10 10', 'input tap 40 50']);
    }
    assert.equal(reads, 2);
  });
}

test('session deletion waits for a managed restart before releasing the app', async () => {
  const driver = new ApkSimDriver();
  const events: string[] = [];
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  driver.queryAppState = async () => 1;
  driver.process = {
    path: '',
    pid: undefined,
    display: undefined,
    isInstalled: async () => true,
    terminate: async () => {},
    restart: async () => {
      started.resolve();
      await resume.promise;
      events.push('running');
    },
    stop: async () => {
      events.push('stopped');
    },
  };
  const activation = driver.activateApp('demo');
  await started.promise;
  const deletion = driver.deleteSession();
  await assert.rejects(driver.activateApp('demo'), /closing/);
  resume.resolve();
  await Promise.all([activation, deletion]);
  assert.deepEqual(events, ['running', 'stopped']);
});

test('failed activation stops the process so retry applies the environment again', async () => {
  const driver = new ApkSimDriver();
  driver.packageName = 'demo';
  let running = false;
  let attempts = 0;
  driver.queryAppState = async () => (running ? 4 : 1);
  driver.process = {
    path: '',
    display: undefined,
    pid: undefined,
    isInstalled: async () => true,
    stop: async () => {},
    restart: async () => {
      running = true;
    },
    terminate: async () => {
      running = false;
    },
  };
  driver.configureEnvironment = async () => {
    if (++attempts === 1) {
      throw Error('configuration failed');
    }
  };
  await assert.rejects(driver.activateApp('demo'), /configuration failed/);
  assert.equal(running, false);
  await driver.activateApp('demo');
  assert.equal(attempts, 2);
  assert.equal(running, true);
});

test('phone-bars uses the packaged system bar profile', () => {
  const {profile} = appOptions({apksimInstance: 'demo', appPackage: 'dev.test', apksimProfile: 'phone-bars'});
  assert.equal(JSON.parse(readFileSync(profile!, 'utf8')).systemBars, true);
});

for (const command of ['activateApp', 'terminateApp', 'queryAppState', 'isAppInstalled'] as const) {
  test('mobile: ' + command + ' forwards appId', async () => {
    const {driver} = simulator();
    let received;
    Object.assign(driver, {
      [command]: (appId: string) => {
        received = appId;
      },
    });
    await assert.rejects(driver.execute('mobile: ' + command, [{}]));
    await driver.execute('mobile: ' + command, [{appId: 'dev.test'}]);
    assert.equal(received, 'dev.test');
  });
}
test('mobile keyboard commands use the current IME', async () => {
  const {driver, commands} = simulator();
  assert.equal(await driver.execute('mobile: isKeyboardShown'), false);
  await driver.execute('mobile: hideKeyboard');
  assert.deepEqual(commands, ['input ime', 'input ime']);
});

test('only client scripts inherit zero and unlimited WebView timeouts', async () => {
  const driver = new ApkSimDriver();
  driver.context = 'WEBVIEW_demo';
  const timeouts: (number | null | undefined)[] = [];
  driver.bridge = {
    connected: true,
    env: {APKSIM_WEB_SOCKET: '', APKSIM_WEB_TOKEN: 'a-b-c-d-e'},
    close() {},
    async run(_script, _args, timeout) {
      timeouts.push(timeout);
      return [];
    },
  };
  for (const timeout of [0, null]) {
    driver.setScriptTimeout(timeout);
    await driver.execute('return 42');
    assert.equal(timeouts.pop(), timeout);
    await driver.title();
    await driver.getUrl();
    await driver.getPageSource();
    await driver.active();
    await driver.back();
    await driver.click('field');
    await driver.findElOrEls('id', 'field', true);
    assert.deepEqual(timeouts.splice(0), Array(7).fill(undefined));
  }
});

test('only a WebView lookup retries once when Back exposes another connection', async () => {
  const driver = new ApkSimDriver();
  driver.context = 'WEBVIEW_demo';
  let calls = 0;
  driver.bridge = {
    connected: true,
    env: {APKSIM_WEB_SOCKET: '', APKSIM_WEB_TOKEN: 'a-b-c-d-e'},
    close() {},
    async run() {
      calls++;
      if (calls === 2) {
        return [{id: 'original'}];
      }
      throw new errors.NoSuchContextError();
    },
  };
  assert.deepEqual(await driver.findElOrEls('id', 'field', false), {id: 'original'});
  assert.equal(calls, 2);
  await assert.rejects(driver.click('field'), errors.NoSuchContextError);
  assert.equal(calls, 3);
  await assert.rejects(driver.findElOrEls('id', 'field', false), errors.NoSuchContextError);
  assert.equal(calls, 5);
});

test('app-namespaced alert titles are read only from the active window', async () => {
  const {driver} = simulator();
  const title = {class: 'Text', resourceId: 'demo:id/alertTitle', text: 'Delete file?'};
  const message = {class: 'Text', resourceId: 'android:id/message', text: 'This cannot be undone.'};
  const children = [title, message];
  driver.tree = async () =>
    snapshot(
      {
        windows: [
          {name: 'demo/.Main', root: {class: 'Frame', children: [{...title, text: 'Background'}]}},
          {name: 'dialog', focused: true, root: {class: 'Frame', children}},
        ],
      },
      true,
    );
  assert.equal(await driver.getAlertText(), 'Delete file?\nThis cannot be undone.');
  children.pop();
  assert.equal(await driver.getAlertText(), 'Delete file?');
  children.pop();
  await assert.rejects(driver.getAlertText(), {name: 'NoAlertOpenError'});
});
