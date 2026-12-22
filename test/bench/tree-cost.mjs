import assert from 'node:assert/strict';

import {locate, snapshot} from '../../build/lib/source.js';
import {XPathEvaluator} from '../../build/lib/xpath.js';

console.log(
  'Children | Selector | Repeat (ms) | Reused input (ms) | New tree (ms) | Other rows changed (ms) | Scrolled (ms) | New evaluator (ms)',
);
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
    ['xpath', '//android.widget.TextView[matches(@text,"^Row [3]$")]'],
    ['xpath', '(//android.widget.TextView)[4]'],
    ['xpath', '//android.widget.TextView[contains(normalize-space(@text),"Row 3") and @resource-id="row3"]'],
    ['xpath', '//android.widget.TextView[matches(@text,"^Row (3|three)$")]'],
    ['xpath', '//android.widget.TextView[lower-case(@text)="row 3" and @enabled="true"]'],
    ['xpath', '(//*[@enabled="true" and starts-with(@text,"Row ")])[4]'],
    ['xpath', '//android.widget.TextView[@resource-id="row3" and not(@enabled="false")]'],
    ['xpath', '//android.widget.TextView[@resource-id="row3" and not(@enabled="false" or @text="")]'],
    ['xpath', '//android.widget.TextView[@resource-id="row3" and not(@enabled="false" or string(@text)="")]'],
    ['xpath', '//android.widget.TextView[@resource-id="row2"]/following-sibling::android.widget.TextView[1]'],
    ['xpath', '//android.widget.TextView[@*="row3"]'],
  ]) {
    const stats = [];
    for (const mode of ['repeat', 'dom', 'fresh', 'changed', 'scroll', 'cold']) {
      const samples = [];
      const cold = mode === 'cold';
      for (let i = 0; i < (cold ? 7 : 25); i++) {
        const evaluator = cold ? new XPathEvaluator() : undefined;
        const input = mode === 'changed' || mode === 'scroll' ? structuredClone(windows) : windows;
        if (mode === 'scroll') {
          // Rotate only the text values around row 3 so its expected ID stays fixed.
          const rows = input[0].root.children.filter((child) => child.resourceId !== 'row3');
          const text = rows.map((child) => child.text);
          rows.forEach((row, index) => {
            row.text = text[(index + i) % rows.length];
          });
        }
        if (mode === 'changed') {
          for (const [index, child] of input[0].root.children.entries()) {
            child.text = index === 3 ? 'Row 3' : 'Row ' + index + '-' + i;
          }
        }
        const t = mode === 'repeat' || mode === 'dom' ? tree : snapshot({windows: input});
        if (mode === 'dom') {
          t.lastXPath = undefined;
        }
        const start = performance.now();
        const found = await locate(t, using, selector, scoped ? t.all[0] : undefined, evaluator);
        const time = performance.now() - start;
        evaluator?.close();
        assert.equal(found.length, 1);
        assert.equal(found[0].id, 'row3');
        if (cold || i >= 5) {
          samples.push(time);
        }
      }
      samples.sort((a, b) => a - b);
      stats.push((cold ? samples[3] : (samples[9] + samples[10]) / 2).toFixed(5));
    }
    console.log(count, selector, ...stats);
  }
}
