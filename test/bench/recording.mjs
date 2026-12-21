// Compare the same session with capture off/on, reversing order in round two.
import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

import {mobile} from '../request.mjs';
import {open, until} from './sessions.mjs';

const {cmd, find, close} = await open(0, process.env.APKSIM_APP);
// UA2's screenrecord backend still uses its own routes in the pinned driver.
const ua2 = Boolean(process.env.ANDROID_SERIALS);
const start = (options) =>
  ua2 ? cmd('/appium/start_recording_screen', {options}) : mobile(cmd, 'startRecordingScreen', options);
const stop = () => (ua2 ? cmd('/appium/stop_recording_screen', {}) : mobile(cmd, 'stopRecordingScreen'));
const check = (clip) => assert.equal(Buffer.from(clip, 'base64').toString('ascii', 4, 8), 'ftyp');
let row = 0;
async function step() {
  row = (row % 4) + 1;
  await cmd((await find('row' + row)) + '/click', {});
  const status = await find('status');
  await until(() => cmd(status + '/text'), 'Selected ' + row);
  assert((await cmd('/source')).includes('text="Selected ' + row + '"'));
}

try {
  await cmd('/timeouts', {implicit: 5000});
  await step();
  const samples = [[], []];
  for (const capture of [0, 1, 1, 0]) {
    if (capture) {
      await start({videoSize: '540x1200'});
    }
    const begin = performance.now();
    let count = 0;
    do {
      await step();
      count++;
    } while (performance.now() - begin < 3000);
    samples[capture].push((count * 1000) / (performance.now() - begin));
    if (capture) {
      check(await stop());
    }
  }
  const [off, on] = samples.map(([a, b]) => (a + b) / 2);
  console.log(
    'Recording loops/s window=%s off=%s on=%s change=%s%',
    process.env.APKSIM_WINDOW,
    off.toFixed(2),
    on.toFixed(2),
    (100 * (on / off - 1)).toFixed(1),
  );

  if (!ua2) {
    await start({timeLimit: '1', videoSize: '540x1200'});
    await wait(2200);
    check(await start({videoSize: '540x1200'}));
    await wait(1000);
    check(await stop());
    assert.equal(await stop(), '');

    // A rejected restart must leave the last finalized clip available for retrieval.
    await start({videoSize: '540x1200'});
    await wait(1000);
    assert.equal(await cmd('/appium/device/terminate_app', {appId: 'dev.example.simcheck'}), true);
    await assert.rejects(start({forceRestart: true}), {code: 'unsupported operation'});
    check(await stop());
    console.log('PASS recording retained after app termination');
  }
} finally {
  await close();
}
