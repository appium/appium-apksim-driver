import assert from 'node:assert/strict';
import {test} from 'node:test';

import {PNG} from 'pngjs';

import {type Source, parseTouchSteps} from '../../lib/actions.js';
import {ApkSimDriver} from '../../lib/driver.js';
import {request, socketPath} from '../../lib/socket.js';
import {snapshot, type View} from '../../lib/source.js';

test('rejects invalid instances and multiline commands', async () => {
  assert.throws(() => socketPath('../demo'), {name: 'InvalidArgumentError'});
  assert.throws(() => socketPath(undefined), {name: 'InvalidArgumentError'});
  await assert.rejects(request('unused', 'ping\nhelp'), {
    name: 'InvalidArgumentError',
    message: /single command/,
  });
});

function fixture() {
  const driver = new ApkSimDriver();
  const view: View = {
    class: 'android.widget.Button',
    desc: 'counter',
    text: 'A & B',
    id: 'count',
    shown: true,
  };
  driver.tree = async () => snapshot({windows: [{name: 'app', root: view}]});
  return {view, driver};
}

for (const [strategy, selector] of [
  ['id', 'count'],
  ['class name', 'android.widget.Button'],
  ['accessibility id', 'counter'],
  ['xpath', '//android.widget.Button[@text="A & B"]'],
]) {
  test('resolves ' + strategy + ' and rechecks identity after UI changes', async () => {
    const {driver, view} = fixture();
    const ref = await driver.findElOrEls(strategy, selector, false);
    const [id] = Object.values(ref);
    assert.match(await driver.getPageSource(), /A &amp; B/);
    view.text = 'Changed';
    assert.equal(await driver.getText(id), 'Changed');
    view.id = 'other';
    await assert.rejects(driver.getText(id), {name: 'StaleElementReferenceError'});
  });
}
test('excludes hidden views and masks passwords', async () => {
  const {driver, view} = fixture();
  view.password = true;
  assert.doesNotMatch(await driver.getPageSource(), /A &amp; B/);
  view.shown = false;
  assert.deepEqual(await driver.findElOrEls('class name', view.class, true), []);
});

const swipe: Source = {
  type: 'pointer',
  parameters: {pointerType: 'touch'},
  actions: [
    {type: 'pointerMove', x: 20, y: 800},
    {type: 'pointerDown', button: 0},
    {type: 'pointerMove', x: 20, y: 200, duration: 450},
    {type: 'pointerUp', button: 0},
  ],
};
test('translates a complete swipe', async () => {
  const driver = new ApkSimDriver();
  driver.command = async (cmd) => {
    assert.equal(cmd, 'input swipe 20 800 20 200 450');
    return Buffer.alloc(0);
  };
  await driver.performActions([swipe]);
});
test('reports the display rectangle for MCP', async () => {
  const driver = new ApkSimDriver();
  driver.command = async (cmd) => {
    assert.equal(cmd, 'display');
    return Buffer.from('{"width":1080,"height":2400}');
  };
  assert.deepEqual(await driver.getWindowRect(), {x: 0, y: 0, width: 1080, height: 2400});
});
test('resolves pointer offsets and keeps a single swipe on the fast path', async () => {
  const driver = new ApkSimDriver();
  const calls: string[] = [];
  driver.command = async (line) => {
    calls.push(line);
    return Buffer.alloc(0);
  };
  const move = {type: 'pointerMove', origin: 'pointer', x: -10, y: -600, duration: 450};
  await driver.performActions([{...swipe, actions: swipe.actions.with(2, move)}]);
  assert.deepEqual(calls, ['input swipe 20 800 10 200 450']);
});

test('accumulates relative moves across a pause and validates the full path before touching', async () => {
  const driver = new ApkSimDriver();
  const calls: string[] = [];
  driver.command = async (line) => {
    calls.push(line);
    return Buffer.alloc(0);
  };
  const move = {type: 'pointerMove', origin: 'pointer', x: 10, y: -100, duration: 0};
  const actions = swipe.actions.toSpliced(2, 1, move, {type: 'pause', duration: 1}, move);
  for (const invalid of [{x: -31}, {y: -701}, {duration: -1}, {duration: 5001}, {x: 0.5}, {origin: 'invalid'}]) {
    await assert.rejects(driver.performActions([{...swipe, actions: actions.with(4, {...move, ...invalid})}]), {
      name: 'InvalidArgumentError',
    });
  }
  assert.deepEqual(calls, []);
  await driver.performActions([{...swipe, actions}]);
  assert.deepEqual(calls, ['input down 20 800', 'input move 30 700', 'input move 40 600', 'input up 40 600']);
});

const paused = (duration: number) => [{...swipe, actions: swipe.actions.toSpliced(2, 0, {type: 'pause', duration})}];
test('honors the pause used by MCP scroll and cancels interrupted touches', async () => {
  assert.equal(parseTouchSteps(paused(250)[0].actions).path[0], 250);
  const driver = new ApkSimDriver();
  const calls: string[] = [];
  driver.command = async (cmd) => {
    calls.push(cmd);
    if (cmd.startsWith('input move')) {
      throw Error('interrupted');
    }
    return Buffer.alloc(0);
  };
  await assert.rejects(driver.performActions(paused(1)), /interrupted/);
  assert.equal(calls[0], 'input down 20 800');
  assert.equal(calls.at(-1), 'input cancel 20 800');
});
for (const [label, actions] of Object.entries({
  empty: [],
  negativePause: paused(-1),
  longPause: paused(5001),
  multi: [swipe, swipe],
  partial: [{...swipe, actions: swipe.actions.slice(0, 2)}],
  relative: [{...swipe, actions: swipe.actions.with(0, {...swipe.actions[0], origin: 'pointer'})}],
})) {
  test('rejects ' + label + ' gestures', () =>
    assert.rejects(new ApkSimDriver().performActions(actions), {name: 'InvalidArgumentError'}),
  );
}
test('uses one snapshot before tapping an editor and checks focus again after the tap', async () => {
  const {driver, view} = fixture();
  Object.assign(view, {class: 'android.widget.EditText', enabled: true, bounds: [0, 0, 80, 32]});
  const [id] = Object.values(await driver.findElOrEls('id', 'count', false));
  const calls: string[] = [];
  const tree = driver.tree;
  driver.tree = async () => {
    calls.push('dump-views');
    return tree();
  };
  driver.command = async (cmd) => {
    calls.push(cmd);
    if (cmd === 'input tap 40 16') {
      view.focused = true;
    }
    return Buffer.from('{"connection":"active"}');
  };
  await driver.setValue('ok', id);
  assert.deepEqual(calls, ['dump-views', 'input tap 40 16', 'input ime', 'dump-views', 'input text "ok"']);
});

test('accepts focused Compose editors before first IME commit and quotes the payload', async () => {
  const {driver, view} = fixture();
  Object.assign(view, {enabled: true, focused: true, class: 'android.widget.EditText'});
  const calls: string[] = [];
  driver.command = async (cmd) => {
    calls.push(cmd);
    return Buffer.from(JSON.stringify({connection: 'none', lastStartInput: 'connection=true'}));
  };
  const [id] = Object.values(await driver.findElOrEls('id', 'count', false));
  const text = '日本語 "Hello"\n';
  await driver.setValue(text, id);
  assert.deepEqual(calls, ['input ime', 'input text ' + JSON.stringify(text)]);
});

test('clear deletes around the current cursor, including UTF-16 pairs', async () => {
  const {driver} = fixture();
  const calls: string[] = [];
  driver.focusEditor = async () => ({class: 'android.widget.EditText', text: '日🗼'});
  driver.command = async (line) => {
    calls.push(line);
    return Buffer.alloc(0);
  };
  await driver.clear('1');
  assert.deepEqual(calls, ['input delete 3 3']);
});

test('does not type into a non-editor', async () => {
  const {driver} = fixture();
  const [id] = Object.values(await driver.findElOrEls('id', 'count', false));
  await assert.rejects(driver.setValue('value', id), {name: 'ElementNotInteractableError'});
});

test('reads current Compose bounds before tapping', async () => {
  const {driver, view} = fixture();
  Object.assign(view, {enabled: true, bounds: [0, 0, 10, 10], virtual: true, virtualId: 5});
  const [id] = Object.values(await driver.findElOrEls('id', 'count', false));
  view.bounds = [10, 12, 40, 34];
  assert.deepEqual(await driver.getElementRect(id), {x: 10, y: 12, width: 30, height: 22});
  driver.command = async (line) => {
    assert.equal(line, 'input tap 25 23');
    return Buffer.alloc(0);
  };
  await driver.click(id);
  view.virtualId = 6;
  await assert.rejects(driver.click(id), {name: 'StaleElementReferenceError'});
});
test('requires a local simulator instance name', async () => {
  const driver = new ApkSimDriver();
  await assert.rejects(
    driver.createSession({
      alwaysMatch: {platformName: 'Android', 'appium:apksimInstance': '../outside'},
      firstMatch: [{}],
    }),
    {name: 'InvalidArgumentError', message: /Invalid instance name/},
  );
  assert.equal(driver.sessionId, null);
});

test('preserves connection failures as the cause of a failed session', async () => {
  const driver = new ApkSimDriver();
  const cause = new Error('connection refused');
  driver.command = async () => {
    throw cause;
  };
  await assert.rejects(
    driver.createSession({
      alwaysMatch: {platformName: 'Android', 'appium:apksimInstance': 'demo'},
      firstMatch: [{}],
    }),
    {name: 'SessionNotCreatedError', cause},
  );
  assert.equal(driver.sessionId, null);
});

test('sends a viewport tap with no drag', async () => {
  const driver = new ApkSimDriver();
  const calls: string[] = [];
  driver.command = async (line) => {
    calls.push(line);
    return Buffer.alloc(0);
  };
  await driver.performActions([{...swipe, actions: swipe.actions.toSpliced(2, 1)}]);
  assert.deepEqual(calls, ['input tap 20 800']);
});
test('validates paired key actions before sending text', async () => {
  const driver = new ApkSimDriver();
  const calls: string[] = [];
  driver.command = async (line) => {
    calls.push(line);
    return Buffer.alloc(0);
  };
  const keys = (values: string[]) => [
    {
      type: 'key',
      actions: values.flatMap((value) => [
        {type: 'keyDown', value},
        {type: 'keyUp', value},
      ]),
    },
  ];
  await assert.rejects(driver.performActions(keys(['a', '\uE008'])), {name: 'InvalidArgumentError'});
  assert.deepEqual(calls, []);
  await driver.performActions(keys(['日', '\uE003', '\uE007']));
  assert.deepEqual(calls, ['input text "日"', 'input key DEL', 'input key ENTER']);
});

test('element screenshots preserve the full PNG or crop the current frame with alpha', async (t) => {
  const driver = new ApkSimDriver();
  const image = new PNG({width: 4, height: 3});
  for (let i = 0; i < image.data.length; i++) {
    image.data[i] = i * 5;
  }
  let frame = PNG.sync.write(image, {filterType: 2});
  let captures = 0;
  driver.command = async (line) => {
    assert.equal(line, 'screenshot');
    captures++;
    return frame;
  };
  driver.tree = async () =>
    snapshot({
      windows: [
        {
          root: {
            class: 'Panel',
            id: 'panel',
            bounds: [0, 0, 4, 3],
            children: [{class: 'Button', id: 'button', bounds: [1, 1, 3, 3]}],
          },
        },
      ],
    });
  const capture = async (id: string) => {
    const ref = await driver.findElOrEls('id', id, false);
    return Buffer.from(await driver.getElementScreenshot(Object.values(ref)[0]), 'base64');
  };
  const decode = t.mock.method(PNG.sync, 'read');
  assert.deepEqual(await capture('panel'), frame);
  assert.equal(decode.mock.callCount(), 0);

  // A resize between the bounds lookup and the screenshot requires cropping even at (0, 0).
  frame = PNG.sync.write(new PNG({width: 5, height: 4}));
  const partial = await capture('panel');
  assert.equal(decode.mock.callCount(), 0);
  decode.mock.restore();
  const resized = PNG.sync.read(partial);
  assert.deepEqual([resized.width, resized.height], [4, 3]);
  frame = frame.subarray(0, -12);
  await assert.rejects(capture('panel'));
  for (const red of [67, 129]) {
    image.data[20] = red;
    frame = PNG.sync.write(image);
    const crop = PNG.sync.read(await capture('button'));
    assert.deepEqual([crop.width, crop.height], [2, 2]);
    assert.deepEqual(crop.data, Buffer.concat([image.data.subarray(20, 28), image.data.subarray(36, 44)]));
  }
  frame = PNG.sync.write(new PNG({width: 2, height: 2}));
  await assert.rejects(capture('panel'), {name: 'UnableToCaptureScreen'});
  assert.equal(captures, 6);
  frame = PNG.sync.write(new PNG({width: 5, height: 4}));
  const [panel, button] = await Promise.all([capture('panel'), capture('button')]);
  assert.equal(PNG.sync.read(panel).width, 4);
  assert.equal(PNG.sync.read(button).width, 2);
});

for (const cls of [
  'androidx.appcompat.widget.AppCompatEditText',
  'com.google.android.material.textfield.TextInputEditText',
]) {
  test('sends mixed text and keys to ' + cls, async () => {
    const {driver, view} = fixture();
    Object.assign(view, {enabled: true, focused: true, class: cls});
    const calls: string[] = [];
    driver.command = async (line) => {
      calls.push(line);
      return Buffer.from('{"connection":"active"}');
    };
    const [id] = Object.values(await driver.findElOrEls('id', 'count', false));
    await assert.rejects(driver.setValue('skip\uE008', id), {name: 'InvalidArgumentError'});
    await driver.setValue('日本語\uE007ok', id);
    assert.deepEqual(calls, ['input ime', 'input text "日本語"', 'input key ENTER', 'input text "ok"']);
  });
}

test('validates WebdriverIO grouped keys and pauses before input', async () => {
  const driver = new ApkSimDriver();
  const calls: string[] = [];
  driver.command = async (line) => {
    calls.push(line);
    return Buffer.alloc(0);
  };
  const actions = [
    {type: 'keyDown', value: 'a'},
    {type: 'keyDown', value: 'a'},
    {type: 'keyDown', value: '\uE007'},
    {type: 'pause', duration: 10},
    {type: 'keyUp', value: 'a'},
    {type: 'keyUp', value: 'a'},
    {type: 'keyUp', value: '\uE007'},
  ];
  await assert.rejects(driver.performActions([{type: 'key', actions: actions.slice(0, -1)}]));
  assert.deepEqual(calls, []);
  await driver.performActions([{type: 'key', actions}]);
  assert.deepEqual(calls, ['input text "a"', 'input text "a"', 'input key ENTER']);
});

test('WebView rejects mixed special keys before sending any text', async () => {
  const driver = new ApkSimDriver();
  driver.context = 'WEBVIEW_demo';
  await assert.rejects(driver.setValue(['hello', '\uE007'], 'field'), {name: 'UnsupportedOperationError'});
});

test('Appium dispatches commands from every mixin on the same session', async (t) => {
  const {driver} = fixture();
  t.after(() => driver.deleteSession());
  const commands: string[] = [];
  driver.command = async (line) => {
    commands.push(line);
    return Buffer.from('frame');
  };
  const [id] = Object.values(await driver.findElOrEls('id', 'count', false));
  assert.equal(await driver.executeCommand('getCurrentContext'), 'NATIVE_APP');
  assert.equal(await driver.executeCommand('getText', id), 'A & B');
  assert.equal(await driver.executeCommand('getScreenshot'), Buffer.from('frame').toString('base64'));
  driver.focusEditor = async () => ({class: 'android.widget.EditText', text: 'test'});
  await driver.executeCommand('clear', id);
  assert.deepEqual(commands, ['screenshot', 'input delete 4 4']);
});

test('element screenshot bursts bound captures and recover after an error', async () => {
  const driver = new ApkSimDriver();
  driver.getElementRect = async () => ({x: 0, y: 0, width: 1, height: 1});
  const frame = PNG.sync.write(new PNG({width: 2, height: 2}));
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let calls = 0;
  driver.command = async () => {
    const count = ++calls;
    if (count === 2) {
      entered.resolve();
    }
    await release.promise;
    return count === 1 ? Buffer.from('invalid') : frame;
  };
  const results = Promise.allSettled(Array.from({length: 6}, () => driver.getElementScreenshot('test')));
  await entered.promise;
  const initial = calls;
  release.resolve();
  const settled = await results;
  assert.equal(initial, 2);
  assert.equal(settled.filter((r) => r.status === 'fulfilled').length, 5);
});

test('deletion cancels queued element screenshots before fetching another frame', async () => {
  const driver = new ApkSimDriver();
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  driver.getElementRect = async () => {
    calls++;
    await gate.promise;
    return {x: 0, y: 0, width: 1, height: 1};
  };
  driver.command = async () => {
    throw new Error('unexpected capture');
  };
  const results = Promise.allSettled(Array.from({length: 4}, () => driver.getElementScreenshot('test')));
  await driver.deleteSession();
  gate.resolve();
  for (const result of await results) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.name, 'NoSuchDriverError');
  }
  assert.equal(calls, 2);
});

test('partial screenshots preserve pixels at the bottom of RGB and RGBA frames', async () => {
  const driver = new ApkSimDriver();
  const image = new PNG({width: 32, height: 64});
  for (let i = 0; i < image.data.length; i++) {
    image.data[i] = (i * 37) % 256;
  }
  driver.getElementRect = async () => ({x: 17, y: 56, width: 15, height: 8});
  for (const colorType of [2, 6] as const) {
    const frame = PNG.sync.write(image, {colorType, filterType: 4});
    driver.command = async () => frame;
    const expected = new PNG({width: 15, height: 8});
    PNG.bitblt(PNG.sync.read(frame), expected, 17, 56, 15, 8, 0, 0);
    const result = PNG.sync.read(Buffer.from(await driver.getElementScreenshot('edge'), 'base64'));
    assert.deepEqual(result.data, expected.data);
  }
});
