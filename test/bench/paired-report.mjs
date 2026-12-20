import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const groups = ['before', 'after'].map((name) => rows.filter((r) => r.backend === name && r.index > 0));
for (const group of groups) {
  assert.deepEqual(
    group.map((row) => row.index),
    Array.from({length: 12}, (_, i) => i + 1),
  );
}

function median(values) {
  assert(values.every((n) => Number.isFinite(n) && n > 0));
  const ordered = values.toSorted((a, b) => a - b);
  return (ordered[5] + ordered[6]) / 2;
}
console.log('| 100 requests | Before (ms) | After (ms) | Change | Faster rounds |');
console.log('| --- | ---: | ---: | ---: | ---: |');
for (const key of ['source', 'id', 'accessibility', 'xpath', 'compound', 'text']) {
  const [before, after] = groups.map((rows) => rows.map((r) => r[key]));
  const old = median(before);
  const current = median(after);
  const faster = after.filter((n, i) => n < before[i]).length;
  console.log(
    '| ' +
      [key, old.toFixed(2), current.toFixed(2), ((current / old - 1) * 100).toFixed(1) + '%', faster + '/12'].join(
        ' | ',
      ) +
      ' |',
  );
}
