import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

import {key, mobile, request} from '../request.mjs';

const caps = JSON.parse(process.env.APPIUM_CAPS);
const {sessionId} = await request('/session', {capabilities: {alwaysMatch: caps, firstMatch: [{}]}});
const path = '/session/' + sessionId;
const cmd = (route, body) => request(path + route, body);
const find = async (value, using = 'id') => '/element/' + (await cmd('/element', {using, value}))[key];
const attr = (element, name) => cmd(element + '/attribute/' + name);
const touch = (actions) =>
  cmd('/actions', {actions: [{type: 'pointer', id: 'finger', parameters: {pointerType: 'touch'}, actions}]});
const move = (origin, x, y, duration = 0) => ({type: 'pointerMove', origin, x, y, duration});
const down = {type: 'pointerDown', button: 0};
const up = {type: 'pointerUp', button: 0};

try {
  await cmd('/timeouts', {implicit: 5000});
  const editor = await find('editor');
  const button = await find('Send', 'accessibility id');
  const list = await find('list');
  const activity = await mobile(cmd, 'getCurrentActivity');
  const {x, y, width, height} = await cmd(list + '/rect');
  console.log({activity, x, y, width, height});
  const startX = Math.floor(x + width / 2);
  const top = Math.floor(y + height * 0.06);
  const bottom = Math.floor(y + height * 0.94);
  const distance = bottom - top;
  assert.equal(activity, '.MainActivity');
  assert.equal(await mobile(cmd, 'getCurrentPackage'), 'dev.example.simcheck');
  for (const [element, expected] of [
    [
      editor,
      {
        name: '',
        text: '',
        className: 'android.widget.EditText',
        resourceId: 'editor',
        contentDescription: 'null',
        hint: 'null',
        longClickable: 'true',
        enabled: 'true',
        displayed: 'true',
      },
    ],
    [
      button,
      {
        name: 'Submit',
        text: 'Submit',
        class: 'android.widget.TextView',
        'resource-id': 'submit',
        'content-desc': 'Send',
        CLASS: 'android.widget.TextView',
        package: 'dev.example.simcheck',
      },
    ],
    [list, {scrollable: 'true', selected: 'false', checked: 'false'}],
  ]) {
    for (const [name, value] of Object.entries(expected)) {
      assert.equal(await attr(element, name), value, name);
    }
  }
  await assert.rejects(attr(editor, 'unknown'), {code: 'unknown command'});
  assert.equal((await cmd('/elements', {using: 'xpath', value: '//*[@name="Submit"]'})).length, 0);
  console.log('Activity and attributes passed');
  await find('row0');
  await touch([move('viewport', startX, bottom), down, move('pointer', 0, -Math.round(height * 0.55), 550), up]);
  await wait(650);
  await find('row9');
  const visible = (value) => cmd('/elements', {using: 'id', value});
  await cmd('/timeouts', {implicit: 0});
  assert.equal((await visible('row0')).length, 0);
  await cmd('/timeouts', {implicit: 5000});
  console.log('Relative swipe revealed row9');
  const half = Math.floor(distance / 2);
  await touch([
    move('viewport', startX, top),
    down,
    move('pointer', 0, half, 230),
    move('pointer', 0, distance - half, 230),
    {type: 'pause', duration: 120},
    up,
  ]);
  await wait(650);
  await find('row0');
  console.log('Two relative moves restored row0');
  await cmd(editor + '/value', {text: 'Hello 日本語'});
  await wait(300);
  assert.equal(await attr(editor, 'name'), 'Hello 日本語');
  await cmd(editor + '/clear', {});
  await wait(300);
  assert.equal(await cmd(editor + '/text'), '');
  console.log('Unicode input and clear passed');
} finally {
  await request(path, undefined, 'DELETE');
}
