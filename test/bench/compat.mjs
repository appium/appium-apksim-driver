import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

import {DOMParser} from '@xmldom/xmldom';
import fontoxpath from 'fontoxpath';

import {ELEMENT_KEY as key} from '../../lib/constants.ts';

const selectors = {
  '//*[@displayed="true"]': 18,
  '//*[@package="dev.example.simcheck"]': 18,
  '//*[@scrollable="true"]': 1,
  '//*[@resource-id="list"]/*': 7,
  '//android.widget.EditText[@focusable="true"]': 1,
  '//*[@content-desc="Send" and @index="2"]': 1,
  '//*[@resource-id="row6" and @bounds="[42,1439][1038,1586]"]': 1,
  '/hierarchy/android.widget.FrameLayout/android.widget.LinearLayout/android.widget.FrameLayout/androidx.compose.ui.platform.ComposeView/android.view.View/android.view.View/android.widget.EditText': 1,
};
export async function compat(cmd, row) {
  const xml = await cmd('/source');
  if (process.env.APKSIM_SOURCE_DIR) {
    const path = join(process.env.APKSIM_SOURCE_DIR, row.backend + '-' + row.index + '.xml');
    writeFileSync(path, xml, {flag: 'wx'});
  }
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  row.bytes = Buffer.byteLength(xml);
  for (const [value, count] of Object.entries(selectors)) {
    assert.equal(fontoxpath.evaluateXPathToNodes(value, doc).length, count, 'source: ' + value);
    assert.equal((await cmd('/elements', {using: 'xpath', value})).length, count, 'lookup: ' + value);
  }
  const path = async (value, context = '', using = 'id') =>
    '/element/' + (await cmd(context + '/element', {using, value}))[key];
  const list = await path('list');
  const child = await path('row0', list);
  assert.equal(await cmd(child + '/text'), 'Row 0');
  assert.equal((await cmd(list + '/elements', {using: 'xpath', value: './/android.widget.TextView'})).length, 7);
  assert.deepEqual(await cmd(list + '/elements', {using: 'id', value: 'editor'}), []);
  const editor = await path('editor');
  for (const [state, expected] of Object.entries({displayed: true, enabled: true, selected: false})) {
    assert.equal(await cmd(editor + '/' + state), expected, state);
    assert.equal(String(await cmd(editor + '/attribute/' + state)), String(expected));
  }
  assert.equal(await cmd(editor + '/attribute/package'), 'dev.example.simcheck');
  assert.equal(String(await cmd(list + '/attribute/scrollable')), 'true');
  const rect = await cmd(editor + '/rect');
  const png = Buffer.from(await cmd(editor + '/screenshot'), 'base64');
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [rect.width, rect.height]);
  row.editor = rect;
  await cmd(editor + '/click', {});
  await wait(400);
  const sendKeys = (values) =>
    cmd('/actions', {
      actions: [
        {
          type: 'key',
          id: 'keyboard',
          actions: values.flatMap((value) => [
            {type: 'keyDown', value},
            {type: 'keyUp', value},
          ]),
        },
      ],
    });
  await sendKeys(['a', 'b']);
  await wait(250);
  assert.equal(await cmd(editor + '/text'), 'ab');
  await cmd('/actions', {
    actions: [
      {
        type: 'pointer',
        id: 'finger',
        parameters: {pointerType: 'touch'},
        actions: [
          {type: 'pointerMove', duration: 0, x: 500, y: 350},
          {type: 'pointerDown', button: 0},
          {type: 'pointerUp', button: 0},
        ],
      },
    ],
  });
  await wait(250);
  assert.equal(await cmd((await path('status')) + '/text'), 'Sent: ab');
  await cmd(editor + '/click', {});
  await wait(400);
  await sendKeys(['\uE003']);
  await wait(1000);
  row.afterBackspace = await cmd(editor + '/text');
  assert.equal(row.afterBackspace, 'a');
  if (row.backend === 'socket') {
    await cmd('/timeouts', {implicit: 350});
    const start = performance.now();
    assert.deepEqual(await cmd('/elements', {using: 'id', value: 'missing'}), []);
    row.waitMs = Math.round(performance.now() - start);
    assert(row.waitMs >= 340);
    await cmd('/timeouts', {implicit: 0});
  }
}
