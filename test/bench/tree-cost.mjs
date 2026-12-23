import assert from 'node:assert/strict';

import {locate, snapshot} from '../../build/lib/source.js';
import {XPathEvaluator} from '../../build/lib/xpath.js';

const evaluator = new XPathEvaluator();
console.log('Children | Selector | Repeat (ms) | Reused input (ms) | New tree (ms)');
for (const count of [20, 500, 700]) {
  const windows = [
    {
      root: {
        class: 'android.widget.FrameLayout',
        children: Array.from({length: count}, (_, i) => ({
          class: 'android.widget.TextView',
          resourceId: 'row' + i,
          text: 'Row ' + i,
          enabled: true,
        })),
      },
    },
  ];
  const tree = snapshot({windows});
  for (const [using, selector, scoped] of [
    ['id', 'row3'],
    ['xpath', '//*[@resource-id="row3"]'],
    ['xpath', '//android.widget.TextView[@resource-id="row3"]'],
    ['xpath', './/android.widget.TextView[@resource-id="row3"]', true],
    ['xpath', '//android.widget.TextView[@resource-id="row3" and @enabled="true"]'],
    ['xpath', '//android.widget.TextView[matches(@text,"^Row 3$")]'],
  ]) {
    const stats = [];
    for (const mode of ['repeat', 'dom', 'fresh']) {
      const samples = [];
      for (let i = 0; i < 25; i++) {
        const t = mode === 'fresh' ? snapshot({windows}) : tree;
        if (mode === 'dom') {
          t.lastXPath = undefined;
        }
        const start = performance.now();
        const found = await locate(t, using, selector, scoped ? t.all[0] : undefined, evaluator);
        const time = performance.now() - start;
        assert.equal(found.length, 1);
        if (i >= 5) {
          samples.push(time);
        }
      }
      samples.sort((a, b) => a - b);
      stats.push(((samples[9] + samples[10]) / 2).toFixed(5));
    }
    console.log(count, selector, ...stats);
  }
}
evaluator.close();
