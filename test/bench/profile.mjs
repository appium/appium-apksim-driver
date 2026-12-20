import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {availableParallelism, totalmem} from 'node:os';
import {setTimeout as delay} from 'node:timers/promises';

import {errors} from 'appium/driver.js';

import {key} from '../request.mjs';
import {prepare, startTrial} from '../simulator.mjs';
import {checkPort, startServer} from './server.mjs';

const {APKSIM_APP, APKSIM_TEST_APP, CLI} = process.env;
const [file, widths = '1,2,4', reps = '4', modes = 'socket,uia2,tuned'] = process.argv.slice(2);
assert(Number.isSafeInteger(Number(reps)) && Number(reps) > 0);
assert(file && CLI && APKSIM_APP, 'Missing output file, CLI or APKSIM_APP');
const sizes = widths.split(',').map(Number);
const backends = modes.split(',');
assert(sizes.every((n) => [1, 2, 4].includes(n)) && backends.every((s) => ['socket', 'uia2', 'tuned'].includes(s)));
const slots = Array.from({length: Math.max(...sizes)}, (_, slot) => ({
  slot,
  instance: 'scale-' + Date.now().toString(36) + '-' + slot,
  port: 16790 + slot,
}));
const hz = Number(execFileSync('getconf', ['CLK_TCK']));
const round = (v) => +v.toFixed(2);
const now = () => performance.now();
const elapsed = (t) => round(now() - t);
// Include the Appium and Android CLI process groups, excluding this HTTP client.
function stats(groups, memory = false) {
  let ticks = 0;
  let pss = 0;
  const matched = new Set();
  for (const pid of readdirSync('/proc').filter((n) => Number(n) > 0)) {
    try {
      const line = readFileSync('/proc/' + pid + '/stat', 'utf8');
      // After removing pid and (comm), fields 5, 14 and 15 are pgrp, utime and stime.
      const f = line.slice(line.lastIndexOf(')') + 2).split(' ');
      if (!groups.includes(+f[2])) {
        continue;
      }
      matched.add(+f[2]);
      ticks += Number(f[11]) + Number(f[12]);
      if (memory && f[0] !== 'Z') {
        const data = readFileSync('/proc/' + pid + '/smaps_rollup', 'utf8');
        pss += Number(data.match(/^Pss:\s+(\d+)/m)[1]);
      }
    } catch (err) {
      if (!['ENOENT', 'ESRCH'].includes(err.code)) {
        throw err;
      }
    }
  }
  assert.equal(matched.size, groups.length);
  return memory ? round(pss / 1024) : ticks;
}

const locators = {id: {using: 'id', value: 'editor'}, xpath: {using: 'xpath', value: '//*[@resource-id="status"]'}};
async function workload(clients, groups, locator) {
  const before = stats(groups);
  const begin = now();
  const durations = await Promise.all(
    clients.map(async (cmd) => {
      const start = now();
      for (let n = 0; n < 100; n++) {
        assert((await cmd('/element', locator))[key]);
      }
      return elapsed(start);
    }),
  );
  const ms = elapsed(begin);
  const cpuMs = ((stats(groups) - before) * 1000) / hz;
  return {ms, durations, cpuMs, rps: round((100000 * clients.length) / ms), pssMiB: stats(groups, true)};
}

async function connect({slot, instance}, mode, begin, sessions) {
  const socket = mode === 'socket';
  const t = now();
  const {sessionId} = await call('/session', {
    capabilities: {
      alwaysMatch: {
        platformName: 'Android',
        'appium:automationName': socket ? 'ApkSim' : 'Comparison',
        ...(socket ? {'appium:apksimInstance': instance} : {'appium:comparisonSlot': slot}),
      },
      firstMatch: [{}],
    },
  });
  const session = elapsed(t);
  assert(sessionId);
  sessions.push(sessionId);
  const cmd = (path, body) => call('/session/' + sessionId + path, body);
  if (!socket) {
    await cmd('/appium/settings', {
      settings: {disableIdLocatorAutocompletion: true, ...(mode === 'tuned' ? {waitForIdleTimeout: 0} : {})},
    });
    const settings = await cmd('/appium/settings');
    assert(mode === 'tuned' ? settings.waitForIdleTimeout === 0 : settings.waitForIdleTimeout > 0);
  }
  while (!(await cmd('/source')).includes('text="Ready"')) {
    if (now() - begin > 60000) {
      throw new errors.TimeoutError('Missing Compose status');
    }
    await delay(50);
  }
  return {cmd, session, ready: elapsed(begin)};
}

async function batch(server, width, mode, index) {
  const sessions = [];
  const active = slots.slice(0, width);
  const begin = now();
  const workers = [];
  try {
    const attempts = await Promise.allSettled(
      active.map(async (slot) => {
        const run = await startTrial(slot.sim, mode, {timeoutSeconds: 150, port: slot.port});
        workers.push(run);
        return connect(slot, mode, begin, sessions);
      }),
    );
    for (const r of attempts) {
      if (r.status === 'rejected') {
        throw r.reason;
      }
    }
    const clients = attempts.map((r) => r.value.cmd);
    const groups = [server.pid, ...workers.map((run) => run.process.pid)];
    const paths = await Promise.all(
      clients.map(async (cmd, i) => {
        const path = '/element/' + (await cmd('/element', locators.id))[key];
        await cmd(path + '/value', {text: 'slot' + i});
        return path;
      }),
    );
    await delay(600);
    await Promise.all(
      clients.map(async (cmd, i) => {
        assert.equal(await cmd(paths[i] + '/text'), 'slot' + i);
        for (const loc of Object.values(locators)) {
          assert((await cmd('/element', loc))[key]);
        }
      }),
    );
    const row = {
      mode,
      width,
      index,
      session: attempts.map((r) => r.value.session),
      ready: attempts.map((r) => r.value.ready),
      pssMiB: stats(groups, true),
    };
    for (const name of ['id', 'xpath']) {
      row[name] = await workload(clients, groups, locators[name]);
    }
    appendFileSync(file, JSON.stringify(row) + '\n');
    console.log('PASS', mode, width, index, row.session, row.ready, row.id.rps, row.xpath.rps, row.pssMiB);
  } finally {
    await Promise.allSettled(sessions.map((id) => call('/session/' + id, undefined, 'DELETE')));
    await Promise.all(workers.map((p) => p.stop()));
  }
}

writeFileSync(file, '', {flag: 'wx'});
console.log('CPUs', availableParallelism(), 'MiB', round(totalmem() / 1048576), 'ticks/s', hz);
const needsRunner = backends.some((mode) => mode !== 'socket');
if (needsRunner) {
  for (const {port} of slots) {
    await checkPort(port);
    await checkPort(port + 100);
  }
}
const apks = needsRunner ? [APKSIM_APP, APKSIM_TEST_APP] : [APKSIM_APP];
for (const slot of slots) {
  slot.sim = await prepare(slot.instance, apks);
}
const server = await startServer(4787, 'error');
const {call} = server;
try {
  for (const width of sizes) {
    for (let i = 0; i < Number(reps); i++) {
      for (const mode of backends) {
        await batch(server, width, mode, i);
      }
      backends.push(backends.shift());
    }
  }
} finally {
  await server.stop();
}
