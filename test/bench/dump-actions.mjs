import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

import {ApkSimDriver} from '../../build/lib/driver.js';
import {socketPath} from '../../build/lib/socket.js';

// Exercise live reads without sending input to the app under measurement.
const [instance, baseline] = process.argv.slice(2);
const {ApkSimDriver: Previous} = await import(pathToFileURL(resolve(baseline)));
async function prepare(Driver) {
  const driver = new Driver();
  driver.path = socketPath(instance);
  const [from, to] = await driver.findElOrEls('xpath', '//*[@text!=""]', true);
  assert.ok(from && to, 'Expected two visible text elements');
  const swipe = [
    {
      type: 'pointer',
      parameters: {pointerType: 'touch'},
      actions: [
        {type: 'pointerMove', origin: from},
        {type: 'pointerDown', button: 0},
        {type: 'pointerMove', origin: to, duration: 100},
        {type: 'pointerUp', button: 0},
      ],
    },
  ];
  const command = driver.command.bind(driver);
  let result;
  driver.command = async (line) => {
    if (line.startsWith('input swipe ')) {
      result.swipe = line;
      return Buffer.alloc(0);
    }
    assert.equal(line, 'dump-views');
    const dump = await command(line);
    result.reads++;
    result.bytes += dump.length;
    return dump;
  };
  return async () => {
    result = {reads: 0, bytes: 0};
    const start = performance.now();
    await driver.performActions(swipe);
    result.ms = performance.now() - start;
    assert.ok(result.swipe);
    return result;
  };
}

const before = await prepare(Previous);
const after = await prepare(ApkSimDriver);
const samples = {before: [], after: []};
for (let i = 0; i < 36; i++) {
  const pair = i % 2 ? {before: await before(), after: await after()} : {after: await after(), before: await before()};
  assert.equal(pair.before.swipe, pair.after.swipe);
  if (i < 6) {
    continue;
  }
  samples.before.push(pair.before);
  samples.after.push(pair.after);
}

console.log('build reads bytes median_ms p95_ms');
for (const [name, rows] of Object.entries(samples)) {
  rows.sort((a, b) => a.ms - b.ms);
  const median = (rows[14].ms + rows[15].ms) / 2;
  console.log(name, rows[15].reads, rows[15].bytes, median.toFixed(3), rows[28].ms.toFixed(3));
}
