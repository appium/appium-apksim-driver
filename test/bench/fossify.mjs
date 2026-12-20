// Exercise native views, modal dialogs and navigation on unmodified Fossify APKs.
import assert from 'node:assert/strict';

import {open, until} from './sessions.mjs';

async function exercise(app, check) {
  const session = await open(0, app);
  try {
    const {cmd, find} = session;
    await cmd('/timeouts', {implicit: 5000});
    const click = async (value) => cmd((await find(value, 'accessibility id')) + '/click', {});
    const visible = (id) => until(async () => (await cmd('/source')).includes('resource-id="' + id + '"'), true);
    await check({cmd, find, click, visible});
  } finally {
    await session.close();
  }
}

const transitions = Number(process.argv[2] ?? 2);
assert(process.env.CALENDAR || process.env.FILES, 'Set CALENDAR or FILES to a Fossify APK');
assert(Number.isSafeInteger(transitions) && transitions > 0);
if (process.env.CALENDAR) {
  await exercise(process.env.CALENDAR, async ({cmd, find, click, visible}) => {
    const prefix = 'org.fossify.calendar:id/';
    const day = prefix + 'month_view_background';
    await find(day);
    const dates = await cmd('/elements', {using: 'id', value: day});
    assert(dates.length >= 28);
    const action = await find('Settings', 'accessibility id');
    assert.equal(await cmd(action + '/attribute/className'), 'android.widget.Button');
    await click('Change view');
    const monthly = await find('//*[@text="Monthly view"]', 'xpath');
    assert.equal(await cmd(monthly + '/attribute/resourceId'), 'null');
    await cmd('/appium/settings', {settings: {enableMultiWindows: true}});
    // UIA2 may suppress the obscured activity even in multi-window mode.
    // The active dialog must stay searchable on both backends.
    await visible(prefix + 'dialog_radio_group');
    await cmd('/back', {});
    await cmd('/appium/settings', {settings: {enableMultiWindows: false}});
    await visible(day);
    for (let i = 0; i < transitions; i++) {
      await click('Settings');
      await visible(prefix + 'settings_nested_scrollview');
      await cmd('/back', {});
      await visible(day);
    }
    console.log('Calendar OK', dates.length, 'days,', transitions, 'settings round trips');
  });
}

if (process.env.FILES) {
  await exercise(process.env.FILES, async ({cmd, find, click, visible}) => {
    const prefix = 'org.fossify.filemanager:id/';
    const list = await find(prefix + 'items_list');
    const items = await cmd(list + '/elements', {using: 'id', value: prefix + 'item_name'});
    assert(items.length > 1);
    await click('Sort by');
    await visible(prefix + 'sorting_dialog_radio_ascending');
    await cmd('/back', {});
    await visible(prefix + 'items_list');
    console.log('File Manager OK', items.length, 'visible names');
  });
}
