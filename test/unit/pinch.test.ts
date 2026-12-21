import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {Source} from '../../lib/actions.js';
import {ELEMENT_KEY} from '../../lib/constants.js';
import {ApkSimDriver} from '../../lib/driver.js';
import {snapshot} from '../../lib/source.js';

function fixture() {
  const driver = new ApkSimDriver();
  const sent: string[] = [];
  driver.command = async (line) => {
    if (line === 'display') {
      return Buffer.from('{"width":1080,"height":2400,"densityDpi":320}');
    }
    sent.push(line);
    return Buffer.alloc(0);
  };
  return {driver, sent};
}

const area = {left: 100, top: 200, width: 401, height: 200, percent: 0.5};
for (const [name, expected] of [
  ['Open', '1 100'],
  ['Close', '100 1'],
]) {
  test('mobile pinch ' + name + ' uses the area center and speed', async () => {
    const {driver, sent} = fixture();
    await driver.execute('mobile: pinch' + name + 'Gesture', [{...area, speed: 1000}]);
    assert.deepEqual(sent, ['input pinch 300 300 ' + expected + ' 99']);
  });
}

for (const invalid of [{percent: 0}, {percent: 1.2}, {width: 2}, {speed: 0}, {speed: 1}, {left: 900}]) {
  test('rejects pinch ' + JSON.stringify(invalid) + ' before input', async () => {
    const {driver, sent} = fixture();
    await assert.rejects(driver.execute('mobile: pinchOpenGesture', [{...area, ...invalid}]), {
      name: 'left' in invalid ? 'MoveTargetOutOfBoundsError' : 'InvalidArgumentError',
    });
    assert.deepEqual(sent, []);
  });
}

function finger(id: string, start: number, end: number, y = 300, duration = 400): Source {
  return {
    id,
    type: 'pointer',
    parameters: {pointerType: 'touch'},
    actions: [
      {type: 'pointerMove', x: start, y: 300},
      {type: 'pointerDown', button: 0},
      {type: 'pointerMove', x: end, y, duration},
      {type: 'pointerUp', button: 0},
    ],
  };
}

test('rejects a non-touch source before resolving any element origins', async () => {
  const {driver, sent} = fixture();
  const left = finger('a', 200, 100);
  left.actions[0].origin = {[ELEMENT_KEY]: 'unknown'};
  const mouse = {...finger('b', 400, 500), parameters: {pointerType: 'mouse'}};
  await assert.rejects(driver.performActions([left, mouse]), {name: 'InvalidArgumentError'});
  assert.deepEqual(sent, []);
});

test('matches reversed finger order, element offsets, relative moves and Selenium padding', async () => {
  const {driver, sent} = fixture();
  const left = finger('left', 100, 250);
  const right = finger('right', 500, 350);
  right.actions[2] = {...right.actions[2], origin: 'pointer', x: -150, y: 0};
  left.actions.push({type: 'pause', duration: 0});
  // Resolve against the same element as the mobile command.
  driver.tree = async () =>
    snapshot({
      windows: [
        {
          name: 'app',
          root: {
            class: 'android.widget.Button',
            id: 'box',
            shown: true,
            bounds: [100, 200, 501, 400],
          },
        },
      ],
    });
  const [id] = Object.values(await driver.findElOrEls('id', 'box', false));
  left.actions[0] = {type: 'pointerMove', origin: {[ELEMENT_KEY]: id}, x: -200};
  await driver.performActions([right, left]);
  await driver.execute('mobile: pinchOpenGesture', [{elementId: id, left: -1, percent: 0.5}]);
  assert.deepEqual(sent, ['input pinch 300 300 200 50 400', 'input pinch 300 300 1 100 50']);
});

for (const [name, right] of Object.entries({
  parallel: finger('b', 400, 300),
  asymmetric: finger('b', 400, 450),
  rotation: finger('b', 400, 500, 350),
  crossing: finger('b', 50, 550),
  timing: finger('b', 400, 500, 300, 401),
})) {
  test('rejects ' + name + ' without moving either finger', async () => {
    const {driver, sent} = fixture();
    await assert.rejects(driver.performActions([finger('a', 200, 100), right]), {
      name: 'UnsupportedOperationError',
    });
    assert.deepEqual(sent, []);
  });
}
