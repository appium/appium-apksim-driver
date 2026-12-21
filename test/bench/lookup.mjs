import assert from 'node:assert/strict';

import {ELEMENT_KEY as key} from '../../lib/constants.ts';

/** Time the same warm HTTP requests on each driver, keeping the Compose screen unchanged. */
export async function lookup(cmd, row, samplesPerCase) {
  const find = async (using, value) => {
    const el = await cmd('/element', {using, value});
    assert(el[key]);
    return el[key];
  };
  const editor = await find('id', 'editor');
  const cases = {
    source: async () => assert((await cmd('/source')).includes('resource-id="editor"')),
    id: () => find('id', 'editor'),
    accessibility: () => find('accessibility id', 'Send'),
    xpath: () => find('xpath', '//*[@resource-id="status"]'),
    compound: () => find('xpath', '//android.widget.EditText[@resource-id="editor" and @enabled="true"]'),
    text: async () => assert.equal(await cmd('/element/' + editor + '/text'), ''),
  };
  for (const fn of Object.values(cases)) {
    await fn();
  }
  const entries = Object.entries(cases);
  for (let i = 0; i < row.index % entries.length; i++) {
    entries.push(entries.shift());
  }
  for (const [name, fn] of entries) {
    if (samplesPerCase) {
      const samples = [];
      for (let i = 0; i < samplesPerCase; i++) {
        const start = performance.now();
        await fn();
        samples.push(performance.now() - start);
      }
      row[name] = samples;
      continue;
    }
    const start = performance.now();
    for (let i = 0; i < 100; i++) {
      await fn();
    }
    row[name] = +(performance.now() - start).toFixed(2);
  }
}
