// Start with prebooted emulators or driver-managed ApkSim instances.
// Report setup separately so the timed loop measures only WebDriver traffic.
import assert from 'node:assert/strict';

import {open, until} from './sessions.mjs';

const [count = 1, rounds = 100, cycles = 1] = process.argv.slice(2).map(Number);
assert([count, rounds, cycles].every((n) => Number.isSafeInteger(n) && n > 0));
assert(process.env.APKSIM_APP, 'Set APKSIM_APP to the Compose APK');
const ids = process.env.ANDROID_SERIALS?.split(',');
if (ids) {
  assert.equal(ids.length, count);
  assert.equal(new Set(ids).size, count);
}
const log = (data) => console.log(JSON.stringify({time: Date.now(), count, ...data}));

async function select({cmd, find}, row) {
  await cmd((await find('row' + row)) + '/click', {});
  const status = await find('status');
  await until(() => cmd(status + '/text'), 'Selected ' + row);
}

async function workload(session, index) {
  const {cmd, find} = session;
  let row = index % 5;
  for (let i = 0; i < rounds; i++) {
    if (i && i % 100 === 0) {
      row = (row + 1) % 5;
      await select(session, row);
    }
    const status = await find('status');
    assert.equal(await cmd(status + '/text'), 'Selected ' + row);
    await find('//*[@resource-id="editor"]', 'xpath');
    assert((await cmd('/source')).includes('text="Selected ' + row + '"'));
    if (index === 0 && (i + 1) % 1000 === 0) {
      log({completed: i + 1});
    }
  }
  return row;
}

// More than five sessions share initial row numbers. Change just one at
// a time and verify every session after each click, outside the timed loop.
async function verifyIsolation(sessions, rows) {
  for (const [index, session] of sessions.entries()) {
    rows[index] = (rows[index] + 1) % 5;
    await select(session, rows[index]);
    await together(
      sessions.map(async ({cmd, find}, i) => {
        const status = await find('status');
        assert.equal(await cmd(status + '/text'), 'Selected ' + rows[i]);
      }),
    );
  }
}

// Wait for peers even on failure so cleanup never races an in-flight session.
async function together(jobs) {
  const results = await Promise.allSettled(jobs);
  const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason);
  if (errors.length) {
    throw new AggregateError(errors);
  }
  return results.map((result) => result.value);
}

for (let cycle = 1; cycle <= cycles; cycle++) {
  const sessions = [];
  const start = performance.now();
  try {
    await together(
      Array.from({length: count}, async (_, index) => {
        const session = await open(index, process.env.APKSIM_APP);
        sessions[index] = session;
        await session.cmd('/timeouts', {implicit: 5000});
        const status = await session.find('status');
        assert.equal(await session.cmd(status + '/text'), 'Ready');
        await select(session, index % 5);
      }),
    );
    const ready = performance.now();
    log({cycle, readyMs: Math.round(ready - start)});
    const rows = await together(sessions.map(workload));
    const elapsed = performance.now() - ready;
    log({cycle, rounds, elapsedMs: Math.round(elapsed), loopsPerSecond: (count * rounds * 1000) / elapsed});
    if (count > 1) {
      await verifyIsolation(sessions, rows);
    }
  } finally {
    await together(sessions.filter(Boolean).map((session) => session.close()));
    log({cycle, closedMs: Math.round(performance.now() - start)});
  }
}
