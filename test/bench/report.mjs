import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const labels = {
  socket: 'ApkSim',
  uia2: 'UA2 server (default idle)',
  tuned: 'UA2 server (idle 0)',
};
const modes = Object.keys(labels).filter((mode) => rows.some((row) => row.backend === mode));
assert(modes.length, 'Expected ApkSim benchmark rows');
const groups = modes.map((mode) => rows.filter((row) => row.backend === mode && row.index > 0));
const size = groups[0].length;
assert(size > 0);
for (const group of groups) {
  assert.deepEqual(
    group.map((row) => row.index),
    Array.from({length: size}, (_, i) => i + 1),
  );
}

function median(numbers) {
  assert(numbers.every(Number.isFinite));
  const sorted = numbers.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

console.log('Median milliseconds, ' + size + ' samples per mode');
console.log('| Step | ' + modes.map((mode) => labels[mode]).join(' | ') + ' |');
console.log('| --- |' + ' ---: |'.repeat(modes.length));
for (const metric of Object.keys(groups[0][0]).filter((key) => !['backend', 'index'].includes(key))) {
  const values = groups.map((group) => median(group.map((row) => row[metric])).toFixed(2));
  console.log('| ' + [metric, ...values].join(' | ') + ' |');
}
