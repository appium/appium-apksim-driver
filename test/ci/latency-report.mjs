import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const rows = readFileSync(process.argv[2], 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
const operations = {
  source: 'getPageSource',
  id: 'findElement (id)',
  accessibility: 'findElement (accessibility id)',
  xpath: 'findElement (XPath)',
  compound: 'findElement (compound XPath)',
  text: 'getText',
};

function latency(backend, operation) {
  const rounds = rows.filter((row) => row.backend === backend && row.index !== 0);
  assert.deepEqual(
    rounds.map((row) => row.index),
    [1, 2, 3, 4],
  );
  const samples = rounds
    .flatMap((row) => {
      const values = row[operation];
      assert(Array.isArray(values) && values.length === 25);
      assert(values.every((value) => Number.isFinite(value) && value > 0));
      return values;
    })
    .sort((a, b) => a - b);
  return {p50: (samples[49] + samples[50]) / 2, p95: samples[94]};
}

const table = Object.entries(operations).map(([key, name]) => {
  const base = latency('before', key);
  const pr = latency('after', key);
  const change = 100 * (pr.p50 / base.p50 - 1);
  const delta = (change > 0 ? '+' : '') + change.toFixed(1) + '%';
  const cells = [base.p50, pr.p50, base.p95, pr.p95].map((ms) => ms.toFixed(2));
  return '| ' + [name, ...cells, delta].join(' | ') + ' |';
});
console.log('## ApkSim command latency · Linux x64');
console.log('');
console.log('| Command | Base p50 (ms) | PR p50 (ms) | Base p95 (ms) | PR p95 (ms) | Δ p50 |');
console.log('| --- | ---: | ---: | ---: | ---: | ---: |');
console.log(table.join('\n'));
console.log('');
console.log(
  '100 warm HTTP requests per command and build on the same Compose screen. Four rounds alternate build order.',
);
console.log(
  'Lower is faster. Positive changes indicate higher latency. Results are informational and can vary between runs.',
);
