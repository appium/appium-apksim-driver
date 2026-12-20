import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {appendFileSync, mkdirSync, writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {prepare, startTrial} from '../simulator.mjs';
import {exercise} from './flow.mjs';
import {checkPort, startServer} from './server.mjs';

const {APKSIM_APP, APKSIM_TEST_APP} = process.env;
const instance = 'bench-' + Date.now().toString(36);
const {env} = process;
const readyMarker = {calendar: 'month_view_background', files: 'TestFolder001'}[env.APKSIM_BENCH] ?? '"Ready"';
const count = Number(process.argv[2] ?? 6);
const file = process.argv[3] ?? 'run-' + Date.now() + '.jsonl';
const port = 4786;

async function trial(backend, index) {
  const run = await startTrial(sim, backend, {
    timeoutSeconds: Number(env.APKSIM_BENCH_TIMEOUT ?? 90),
    profile: env.APKSIM_PROFILE,
    marker: readyMarker,
  });
  try {
    await delay(500);
    const row = {index, backend};
    if (env.APKSIM_BENCH === 'ruby') {
      const script = fileURLToPath(new URL('./client.rb', import.meta.url));
      const output = execFileSync('ruby', [script], {
        env: {...env, BACKEND: backend, APKSIM_INSTANCE: instance, APPIUM_URL: 'http://127.0.0.1:' + port},
        encoding: 'utf8',
        timeout: 60000,
      });
      Object.assign(row, JSON.parse(output.trim().split('\n').at(-1)));
    } else {
      await exercise(call, row, instance);
    }
    console.log('PASS', JSON.stringify(row));
    appendFileSync(file, JSON.stringify(row) + '\n');
  } finally {
    await run.stop();
  }
}

const modes = process.argv.slice(4);
if (!modes.length) {
  modes.push('socket', 'uia2', 'tuned');
}
assert(modes.every((x) => ['socket', 'uia2', 'tuned'].includes(x)));
assert(Number.isSafeInteger(count) && count >= 0);
const needsRunner = modes.some((mode) => mode !== 'socket');
const apks = [];
if (needsRunner) {
  await checkPort(6790);
  apks.push(APKSIM_APP, APKSIM_TEST_APP);
} else if (env.APKSIM_BENCH === 'files') {
  apks.push(APKSIM_APP);
}
const sim = await prepare(instance, apks);
if (env.APKSIM_BENCH === 'files') {
  const dir = env.HOME + '/.apksim/run/' + instance + '/sdcard';
  for (let i = 1; i <= 180; i++) {
    mkdirSync(dir + '/TestFolder' + String(i).padStart(3, '0'), {recursive: true});
  }
}
writeFileSync(file, '', {flag: 'wx'});
const {call, stop} = await startServer(port);
try {
  for (let i = 0; i <= count; i++) {
    for (const backend of modes) {
      try {
        await trial(backend, i);
      } catch (err) {
        console.error('FAILED', backend, err);
        process.exitCode = 1;
      }
    }
    modes.push(modes.shift());
  }
} finally {
  await stop();
}
