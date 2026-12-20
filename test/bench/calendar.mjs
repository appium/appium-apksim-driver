import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

import {key} from '../request.mjs';
import {measureLookups} from './xpath.mjs';

const day = 'org.fossify.calendar:id/month_view_background';
const queries = {
  exact: '//*[@resource-id="' + day + '"]',
  compound: '//android.view.View[@resource-id="' + day + '" and @clickable="true"]',
  contains: '//*[contains(@resource-id,"month_view_background")]',
  matches: '//*[matches(@resource-id,"month_view_background$")]',
  position: '(//*[@resource-id="' + day + '"])[15]',
};

export async function calendar(cmd, row) {
  const find = (value) => cmd('/elements', {using: 'xpath', value});
  const label = (element) => cmd('/element/' + element[key] + '/attribute/content-desc');
  const click = async (value) => {
    const element = await cmd('/element', {using: 'accessibility id', value});
    await cmd('/element/' + element[key] + '/click', {});
  };
  await wait(1000);
  const dates = await cmd('/elements', {using: 'id', value: day});
  assert(dates.length >= 28);
  row.days = dates.length;
  row.first = await label(dates[0]);
  row.last = await label(dates.at(-1));
  const cases = Object.entries(queries);
  for (let i = 0; i < row.index % cases.length; i++) {
    cases.push(cases.shift());
  }
  for (const [name, query] of cases) {
    await measureLookups(
      row,
      name,
      () => find(query),
      async (result) => {
        assert.equal(result.length, name === 'position' ? 1 : dates.length);
        assert.equal(await label(result[0]), await label(dates[name === 'position' ? 14 : 0]));
      },
    );
  }
  row.changed = [];
  for (let i = 0; i < 6; i++) {
    await click(i % 2 ? 'Go to previous month' : 'Go to next month');
    await wait(700);
    const start = performance.now();
    const results = await find(queries.compound);
    row.changed.push(+(performance.now() - start).toFixed(3));
    assert.equal((await label(results[0])) === row.first, Boolean(i % 2));
  }
  row.functions = {};
  for (const query of [
    '//*[matches(@resource-id,"MONTH_VIEW_BACKGROUND$","i")]',
    '//*[ends-with(lower-case(@resource-id),"month_view_background")]',
    '//*[@resource-id=("org.fossify.calendar:id/month_view_background","missing")]',
  ]) {
    try {
      row.functions[query] = (await find(query)).length;
    } catch (err) {
      if (err.code !== 'invalid selector') {
        throw err;
      }
      row.functions[query] = 'invalid selector';
    }
  }
  await click('Settings');
  await wait(800);
  row.settings = {};
  for (const query of [
    '//*[@text="Language"]',
    '//android.widget.TextView[@text="Language"]',
    '//*[@resource-id="org.fossify.calendar:id/settings_language_label"]',
  ]) {
    row.settings[query] = (await find(query)).length;
  }
}
