import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

import {key, mobile} from '../request.mjs';

const swipe = {
  actions: [
    {
      type: 'pointer',
      id: 'finger',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', origin: 'viewport', duration: 0, x: 500, y: 1400},
        {type: 'pointerDown', button: 0},
        {type: 'pointerMove', origin: 'viewport', duration: 450, x: 500, y: 600},
        {type: 'pointerUp', button: 0},
      ],
    },
  ],
};

export async function exercise(call, row, instance) {
  const socket = row.backend === 'socket';
  const {sessionId} = await call('/session', {
    capabilities: {
      alwaysMatch: {
        platformName: 'Android',
        'appium:automationName': socket ? 'ApkSim' : 'Comparison',
        ...(socket ? {'appium:apksimInstance': instance} : {}),
      },
      firstMatch: [{}],
    },
  });
  const cmd = (path, body) => call('/session/' + sessionId + path, body);
  const find = async (value, using = 'id') => '/element/' + (await cmd('/element', {using, value}))[key];
  const measure = async (name, fn) => {
    const start = performance.now();
    const result = await fn();
    row[name] = +(performance.now() - start).toFixed(2);
    return result;
  };
  async function expectText(path, text) {
    const deadline = performance.now() + 5000;
    let actual;
    do {
      actual = await cmd(path + '/text');
      if (actual === text) {
        return;
      }
      await delay(25);
    } while (performance.now() < deadline);
    assert.equal(actual, text);
  }
  try {
    if (!socket) {
      await cmd('/appium/settings', {settings: {disableIdLocatorAutocompletion: true}});
    }
    if (row.backend === 'tuned') {
      await cmd('/appium/settings', {settings: {waitForIdleTimeout: 0}});
      assert.equal((await cmd('/appium/settings')).waitForIdleTimeout, 0);
    }
    if (process.env.APKSIM_BENCH === 'calendar') {
      const {calendar} = await import('./calendar.mjs');
      return await calendar(cmd, row);
    }
    if (['xpath', 'files'].includes(process.env.APKSIM_BENCH)) {
      const {compareXPath} = await import('./xpath.mjs');
      const blocks = Number(process.env.APKSIM_BLOCKS ?? 1);
      if (blocks === 1) {
        return await compareXPath(cmd, row);
      }
      assert(Number.isSafeInteger(blocks) && blocks > 1);
      row.blocks = [];
      for (let index = 0; index < blocks; index++) {
        const block = {index};
        await compareXPath(cmd, block);
        row.blocks.push(block);
      }
      return;
    }
    if (process.env.APKSIM_BENCH === 'node') {
      const button = await find('Send', 'accessibility id');
      const tasks = {
        source: async () => assert.match(await cmd('/source'), /Ready/),
        accessibility: () => find('Send', 'accessibility id'),
        xpath: () => find('//android.widget.EditText', 'xpath'),
        text: () => cmd(button + '/text'),
      };
      const count = Number(process.env.ITERATIONS ?? 20);
      for (const [name, task] of Object.entries(tasks)) {
        await task();
        const start = performance.now();
        for (let i = 0; i < count; i++) {
          await task();
        }
        row[name] = +((performance.now() - start) / count).toFixed(3);
      }
      return;
    }
    if (process.env.APKSIM_BENCH === 'compat') {
      const {compat} = await import('./compat.mjs');
      return await compat(cmd, row);
    }
    if (process.env.APKSIM_BENCH === 'lookup') {
      const {lookup} = await import('./lookup.mjs');
      return await lookup(cmd, row);
    }
    if (socket) {
      assert.equal(await mobile(cmd, 'getCurrentPackage'), 'dev.example.simcheck');
      assert.equal(await mobile(cmd, 'getCurrentActivity'), '.MainActivity');
    }
    await measure('total', async () => {
      const xml = await measure('source', () => cmd('/source'));
      assert.match(xml, /text="Ready"/);
      assert.doesNotMatch(xml, /text="Row 9"/);
      const editor = await measure('find', () => find('editor'));
      const status = await measure('xpath', () => find('//*[@resource-id="status"]', 'xpath'));
      const submit = await measure('accessibility', () => find('Send', 'accessibility id'));
      const type = async (text) => {
        await cmd(editor + '/value', {text});
        await expectText(editor, text);
      };
      await measure('input', () => type('Hello 123'));
      await measure('clear', async () => {
        await cmd(editor + '/clear', {});
        await expectText(editor, '');
      });
      const message = 'Appium 日本語';
      await measure('unicode', () => type(message));
      await measure('submit', async () => {
        await cmd(submit + '/click', {});
        await expectText(status, 'Sent: ' + message);
      });
      await measure('swipe', () => cmd('/actions', swipe));
      // Wait for the list to settle before targeting a moving item.
      await delay(600);
      await measure('select', async () => {
        const row9 = await find('row9');
        await cmd(row9 + '/click', {});
        await expectText(status, 'Selected 9');
      });
      const png = Buffer.from(await measure('screenshot', () => cmd('/screenshot')), 'base64');
      assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1080, 2400]);
    });
  } finally {
    await call('/session/' + sessionId, undefined, 'DELETE');
  }
}
