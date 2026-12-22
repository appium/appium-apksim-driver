// Compare first native XPath commands across compiled driver revisions.
// Pass previous build/lib/driver.js paths, oldest first. Current runs last.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';

const paths = [
  ...process.argv.slice(2).map((p) => pathToFileURL(resolve(p)).href),
  new URL('../../build/lib/driver.js', import.meta.url).href,
];
// Exclude the dump, snapshot and driver from the child startup samples.
// Older revisions without an isolated evaluator have no comparable phase.
const runtimes = paths.map((p) => new URL('./xpath.js', p)).filter((url) => existsSync(url));
const evaluators = await Promise.all(runtimes.map(async (url) => (await import(url.href)).XPathEvaluator));
console.log(
  'Cold evaluator | First reply (ms)',
  runtimes.map((url) => url.href),
);
for (const request of [
  {selector: '//Text[matches(@text,"^Row (3|three)$")]', filter: {values: ['Row 3'], pattern: '^Row (3|three)$'}},
  {selector: '//Text', root: {tag: 'Text', attrs: {text: 'Row 3'}, index: 0, children: []}},
]) {
  const samples = evaluators.map(() => []);
  for (let i = -1; i < 15; i++) {
    for (let j = 0; j < evaluators.length; j++) {
      const k = (j + i + 1) % evaluators.length;
      const evaluator = new evaluators[k]();
      try {
        const start = performance.now();
        const {indices} = await evaluator.run({...request, scoped: false});
        if (i >= 0) {
          samples[k].push(performance.now() - start);
        }
        assert.deepEqual(indices, [0]);
      } finally {
        evaluator.close();
      }
    }
  }
  console.log(
    request.filter ? 'regex' : 'DOM',
    samples.map((a) => +a.sort((x, y) => x - y)[7].toFixed(2)),
  );
}

const drivers = await Promise.all(paths.map(async (p) => (await import(p)).ApkSimDriver));
console.log('Query | Simulated dump delay (ms) | Median first lookup (ms)', paths);
const data = Buffer.from(
  JSON.stringify({
    windows: [
      {
        root: {
          class: 'Panel',
          children: Array.from({length: 700}, (_, i) => ({
            class: 'Text',
            resourceId: 'row' + i,
            text: 'Row ' + i,
            enabled: true,
          })),
        },
      },
    ],
  }),
);
for (const [name, query] of [
  ['not', '//Text[@resource-id="row3" and not(@enabled="false")]'],
  ['regex', '//Text[matches(@text,"^Row (3|three)$")]'],
  ['not-or', '//Text[@resource-id="row3" and not(@enabled="false" or @text="")]'],
  ['DOM', '//Text[@resource-id="row3" and not(@enabled="false" or string(@text)="")]'],
]) {
  for (const ms of name.startsWith('not') ? [0] : [0, 50, 150]) {
    const times = drivers.map(() => []);
    // Rotate which revision goes first. Discard one warm-up per revision.
    for (let i = -1; i < 7; i++) {
      for (let j = 0; j < drivers.length; j++) {
        const k = (j + i + 1) % drivers.length;
        const driver = new drivers[k]();
        driver.command = async (command) => {
          assert.equal(command, 'dump-views');
          if (ms) {
            await delay(ms);
          }
          return data;
        };
        try {
          const start = performance.now();
          const result = await driver.findElOrEls('xpath', query, true);
          if (i >= 0) {
            times[k].push(performance.now() - start);
          }
          assert.equal(result.length, 1);
        } finally {
          await driver.deleteSession();
        }
      }
    }
    console.log(
      name,
      ms,
      times.map((a) => +a.sort((x, y) => x - y)[3].toFixed(2)),
    );
  }
}
