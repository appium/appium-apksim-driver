import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {basename, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

import * as current from '../../build/lib/source.js';
import {XPathEvaluator} from '../../build/lib/xpath.js';

const [baseline, ...files] = process.argv.slice(2);
assert(files.length, 'Pass the previous compiled source.js and one or more screen dumps');
const sourceUrl = pathToFileURL(resolve(baseline));
const previous = await import(sourceUrl.href);
// Each build must run its own evaluator. Older baselines evaluated XPath inline.
const xpathUrl = new URL('./xpath.js', sourceUrl);
const evaluators = [
  existsSync(xpathUrl) ? new (await import(xpathUrl.href)).XPathEvaluator() : undefined,
  new XPathEvaluator(),
];

function ricoView(node) {
  return {
    class: node.class,
    text: node.text ?? '',
    resourceId: node['resource-id'],
    desc: node['content-desc']?.[0],
    enabled: node.enabled,
    bounds: node.bounds,
    visibility: node.visibility?.toUpperCase(),
    children: node.children?.map(ricoView),
  };
}

for (const file of files) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  const dump = data.windows ? data : {windows: [{root: ricoView(data.activity.root)}]};
  const trees = [previous, current].map((engine) => engine.snapshot(dump));
  const nodes = trees[0].all.length;
  assert(nodes && nodes === trees[1].all.length);
  const queries = data.windows
    ? {
        compound: '//*[@resource-id="org.fossify.filemanager:id/item_name" and @text="TestFolder002"]',
        contains: '//*[contains(@text,"TestFolder002")]',
        matches: '//*[matches(@text,"^TestFolder002$")]',
        position: '(//*[@resource-id="org.fossify.filemanager:id/item_name" and starts-with(@text,"TestFolder")])[2]',
      }
    : {
        compound: '//*[@enabled="true" and @displayed="true"]',
        contains: '//*[contains(@class,"Text")]',
        matches: '//*[matches(@class,"Text")]',
        position: '(//*[@displayed="true"])[last()]',
      };
  for (const [name, query] of Object.entries(queries)) {
    const paths = await Promise.all(
      [previous, current].map(async (engine, i) =>
        (await engine.locate(trees[i], 'xpath', query, undefined, evaluators[i])).map((item) => item.path),
      ),
    );
    assert.deepEqual(paths[0], paths[1], file + ' ' + query);
    if (data.windows) {
      assert.equal(paths[0].length, 1);
    }
    const result = {file: basename(file), nodes, name, hits: paths[0].length};
    if (data.windows) {
      for (const reuse of [true, false]) {
        const samples = [[], []];
        for (let i = 0; i < 15; i++) {
          for (const j of i % 2 ? [0, 1] : [1, 0]) {
            const engine = j ? current : previous;
            const tree = reuse ? trees[j] : engine.snapshot(dump);
            // Measure the evaluator independently of repeated-result reuse.
            tree.lastXPath = undefined;
            const start = performance.now();
            const found = await engine.locate(tree, 'xpath', query, undefined, evaluators[j]);
            const duration = performance.now() - start;
            assert.equal(found[0].view.text, 'TestFolder002');
            if (i >= 4) {
              samples[j].push(duration);
            }
          }
        }
        result[reuse ? 'reused' : 'fresh'] = samples.map((s) => +s.sort((a, b) => a - b)[5].toFixed(3));
      }
    }
    console.log(JSON.stringify(result));
  }
}
for (const evaluator of evaluators) {
  evaluator?.close();
}
