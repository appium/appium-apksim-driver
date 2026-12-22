import assert from 'node:assert/strict';
import {test} from 'node:test';

import {DOMParser} from '@xmldom/xmldom';
import fontoxpath from 'fontoxpath';

import {ApkSimDriver} from '../../lib/driver.js';
import {locate, snapshot, type View} from '../../lib/source.js';
import {XPathEvaluator} from '../../lib/xpath.js';

test('a timed-out XPath leaves the next evaluation usable', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  const request = {root: {tag: 'Panel', attrs: {}, index: 0, children: []}, selector: '//Panel', scoped: false};
  await assert.rejects(evaluator.run(request, 1), {name: 'InvalidSelectorError', message: /timed out/});
  assert.deepEqual((await evaluator.run(request)).indices, [0]);
});

test('the XPath subprocess ignores inherited Node options', async () => {
  const previous = process.env.NODE_OPTIONS;
  try {
    process.env.NODE_OPTIONS = '--invalid-test-option';
    const {driver} = fixture();
    assert.ok((await driver.findElOrEls('xpath', '//*', true)).length);
    await driver.deleteSession();
  } finally {
    if (previous === undefined) {
      delete process.env.NODE_OPTIONS;
    } else {
      process.env.NODE_OPTIONS = previous;
    }
  }
});

function fixture() {
  const row: View = {
    class: 'android.widget.TextView',
    id: 'entry',
    text: 'A & "B" <C>\nD',
    bounds: [0, 15, 100, 50],
    enabled: true,
    clickable: true,
    virtual: true,
  };
  const list: View = {
    class: 'android.view.View',
    id: 'items',
    virtual: true,
    bounds: [0, 0, 100, 40],
    children: [row],
  };
  const root: View = {
    class: 'com.android.internal.policy.DecorView',
    bounds: [0, 0, 100, 100],
    children: [
      {class: 'androidx.compose.ui.platform.AndroidViewsHandler'},
      {class: 'android.view.View', bounds: [0, 0, 0, 0]},
      list,
      {...row, id: 'outside', bounds: [0, 60, 100, 80], text: 'Outside'},
    ],
  };
  const driver = new ApkSimDriver();
  driver.tree = async () =>
    snapshot({display: {width: 100, height: 100, rotation: 0}, windows: [{name: 'app/.Main', root}]});
  const find = async (id: string, context?: string) =>
    Object.values(await driver.findElOrEls('id', id, false, context))[0];
  return {driver, row, list, root, find};
}

test('source, attributes and XPath agree on the visible subtree', async () => {
  const {driver, find, row, list} = fixture();
  const xml = await driver.getPageSource();
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const entry = await find('entry');
  const node = fontoxpath.evaluateXPathToFirstNode('//*[@resource-id="entry"]', doc as unknown as Node) as Element;
  for (const [key, value] of Object.entries({
    package: 'app',
    displayed: 'true',
    text: row.text,
    bounds: '[0,15][100,40]',
    enabled: 'true',
    focusable: 'true',
    selected: 'false',
  })) {
    assert.equal(node.getAttribute(key), value, key);
    assert.equal(await driver.getAttribute(key, entry), value, key);
  }
  assert.equal(await driver.getAttribute('resourceId', entry), 'entry');
  assert.equal(await driver.getAttribute('className', entry), row.class);
  assert.equal(node.getAttribute('index'), '0');
  for (const name of ['index', 'unknown', 'packageName']) {
    await assert.rejects(driver.getAttribute(name, entry), {name: 'UnknownCommandError'});
  }
  assert.equal(await driver.getAttribute('CLASS', entry), row.class);
  assert.equal(await driver.getAttribute('name', entry), row.text);
  for (const name of ['hint', 'contentDescription', 'content-desc']) {
    assert.equal(await driver.getAttribute(name, entry), 'null');
  }
  assert.deepEqual(await driver.getElementRect(entry), {x: 0, y: 15, width: 100, height: 25});
  assert.equal(await driver.elementEnabled(entry), true);
  assert.equal(await driver.elementDisplayed(entry), true);
  assert.equal(await driver.elementSelected(entry), false);
  row.selected = true;
  assert.equal(await driver.elementSelected(entry), true);
  const parent = await find('items');
  assert.equal(await driver.getAttribute('scrollable', parent), 'true');
  list.scrollable = false;
  assert.equal(await driver.getAttribute('scrollable', parent), 'false');
  row.shown = false;
  assert.equal(await driver.elementDisplayed(entry), false);
});

test('a nonempty Compose interop host keeps its embedded view', async () => {
  const {driver, root} = fixture();
  assert.doesNotMatch(await driver.getPageSource(), /AndroidViewsHandler/);
  root.children![0].children = [{class: 'android.widget.Button', text: 'Embedded'}];
  assert.match(await driver.getPageSource(), /Embedded/);
});

for (const query of [
  "//*[@resource-id='entry']",
  '//android.widget.TextView[@text="Outside"]',
  "//android.widget.TextView[@resource-id='entry']",
  '//android.widget.Button[@text="Outside"]',
  '//android.widget.TextView[@content-desc=""]',
  '//*[@resource-id="entry" and @enabled="true"]',
  "//android.widget.TextView[@resource-id='outside' and @text='Outside']",
  '//*[@content-desc="" and @enabled="true"]',
  '//*[@text="Outside" or @resource-id="entry"]',
  '//*[@displayed="true"]',
  '//*[@resource-id="items"]/*',
  '//*[contains(@text,"B")]',
  '//*[matches(@text,"^Outside$")]',
  "//*[matches(@text, 'Out')]",
  '//*[matches(@text,"side$")]',
  '//*[matches(@text,"^Out")]',
  '//*[matches(@text,"^Out.*e$")]',
  '//*[starts-with(@text, "Out")]',
  '//*[ends-with(@text, "side")]',
  '//*[matches(@content-desc,"^$") and @resource-id]',

  '(//android.widget.TextView)[1]',
  '(//android.widget.TextView)[10]',
  '//*[@*="outside"]',
  '//*[@unknown or @text="Outside"]',
  '//*[@content-desc=""]',
  '//*[@content-desc="null"]',
  '//*[@name="Outside"]',
  '(//android.widget.TextView)[last()]',
  '//*[@resource-id="entry"]/following::android.widget.TextView',
  '/hierarchy/android.widget.FrameLayout/android.view.View/android.widget.TextView',
]) {
  test('matches serialized XPath ' + query, async () => {
    const {driver} = fixture();
    const doc = new DOMParser().parseFromString(await driver.getPageSource(), 'application/xml');
    const ids = (fontoxpath.evaluateXPathToNodes(query, doc as unknown as Node) as Element[]).map(
      (n) => n.getAttribute('resource-id') ?? '',
    );
    const matches = await driver.findElOrEls('xpath', query, true);
    assert.deepEqual(await Promise.all(matches.map(async (m) => (await driver.current(Object.values(m)[0])).id)), ids);
  });
}

test('scopes locators to the parent and detects stale context', async () => {
  const {driver, list, find} = fixture();
  const parent = await find('items');
  assert.equal((await driver.findElOrEls('class name', 'android.widget.TextView', true, parent)).length, 1);
  assert.equal((await driver.findElOrEls('xpath', './/android.widget.TextView', true, parent)).length, 1);
  assert.deepEqual(await driver.findElOrEls('id', 'outside', true, parent), []);
  assert.deepEqual(await driver.findElOrEls('id', 'items', true, parent), []);
  list.shown = false;
  await assert.rejects(find('entry', parent), {name: 'StaleElementReferenceError'});
});

for (const many of [false, true]) {
  test('implicit wait retries a missing ' + (many ? 'collection' : 'element') + ' with a fresh tree', async () => {
    const {driver, row} = fixture();
    const tree = driver.tree;
    let calls = 0;
    driver.tree = () => {
      row.shown = ++calls > 1;
      return tree();
    };
    driver.implicitWaitMs = 500;
    const result = await driver.findElOrEls('id', 'entry', many);
    assert.equal(calls, 2);
    assert.equal(Array.isArray(result) ? result.length : Object.keys(result).length, 1);
  });
}

for (const query of [
  '//*[matches(lower-case(@text),"^outside$")]',
  '//*[ends-with(lower-case(@text),"side")]',
  '//*[@resource-id=("outside","missing")]',
]) {
  test('evaluates XPath 2 expression ' + query, async () => {
    const {driver, find} = fixture();
    const [match] = await driver.findElOrEls('xpath', query, true);
    assert.equal(await driver.getAttribute('resource-id', Object.values(match)[0]), 'outside');
    assert.deepEqual(await driver.findElOrEls('xpath', query, true, await find('items')), []);
  });
}

test('an unknown locator cannot fall through to accessibility ID', async () => {
  const {driver, row} = fixture();
  row.desc = 'save';
  const tree = await driver.tree();
  assert.equal((await locate(tree, 'accessibility id', 'save')).length, 1);
  await assert.rejects(() => locate(tree, '-android uiautomator', 'save'), {name: 'InvalidSelectorError'});
});

test('literal Compose tags and qualified resource IDs remain distinct', async () => {
  const {driver, row, root} = fixture();
  delete row.id;
  row.testTag = 'editor';
  const qualified = 'com.example:id/editor';
  root.children!.push({class: row.class, resourceId: qualified});
  const tree = await driver.tree();
  for (const id of ['editor', qualified]) {
    assert.deepEqual(
      (await locate(tree, 'id', id)).map((item) => item.id),
      [id],
    );
  }
  assert.deepEqual(await locate(tree, 'id', ''), []);
});

test('invalid XPath fails immediately', async () => {
  const {driver} = fixture();
  driver.implicitWaitMs = 500;
  for (const query of ['//*[', 'count(//*)', '//@text', '//*[@-bad="x"]']) {
    await assert.rejects(driver.findElOrEls('xpath', query, true), {name: 'InvalidSelectorError'});
  }
});

test('only reuses the last document query on the same snapshot', async () => {
  const {driver} = fixture();
  const tree = await driver.tree();
  const query = '//*[contains(@text,"Outside")]';
  const first = await locate(tree, 'xpath', query);
  assert.equal(first.length, 1);
  assert.equal(await locate(tree, 'xpath', query), first);
  const parent = (await locate(tree, 'id', 'items'))[0];
  assert.deepEqual(await locate(tree, 'xpath', query, parent), []);
  assert.notEqual(await locate(await driver.tree(), 'xpath', query), first);
  await locate(tree, 'xpath', '(//android.widget.TextView)[last()]');
  assert.notEqual(await locate(tree, 'xpath', query), first);
});

for (const expression of ['current-dateTime()', 'current-dateTime#0()']) {
  test('re-evaluates time-dependent XPath with ' + expression, async () => {
    const tree = await fixture().driver.tree();
    const query = '//*[' + expression + ' = current-dateTime()]';
    const result = await locate(tree, 'xpath', query);
    assert.ok(result.length);
    assert.notEqual(await locate(tree, 'xpath', query), result);
  });
}

test('always polls the socket and invalidates cached XML and XPath on change', async () => {
  const driver = new ApkSimDriver();
  let text = 'Ready',
    calls = 0;
  driver.command = async (name) => {
    assert.equal(name, 'dump-views');
    calls++;
    return Buffer.from(JSON.stringify({windows: [{name: 'demo/.Test', root: {class: 'android.widget.Button', text}}]}));
  };
  const before = await driver.tree();
  assert.equal(await driver.tree(), before);
  assert.match(await driver.getPageSource(), /Ready/);
  const query = '//android.widget.Button[@text="Ready"]';
  assert.equal((await driver.findElOrEls('xpath', query, true)).length, 1);
  assert.equal((await driver.findElOrEls('xpath', query, true)).length, 1);
  text = 'Clicked';
  assert.deepEqual(await driver.findElOrEls('xpath', query, true), []);
  assert.match(await driver.getPageSource(), /Clicked/);
  text = 'Ready';
  assert.equal((await driver.findElOrEls('xpath', query, true)).length, 1);
  assert.equal(calls, 8);
});

for (const [kind, invalid] of [
  ['control', '\u0001'],
  ['lone surrogate', '\ud800'],
  ['noncharacter', '\uffff'],
]) {
  test('page source and both XPath paths omit XML-invalid ' + kind, async () => {
    const {driver, row, find} = fixture();
    row.text = 'A' + invalid + '𠮷😃';
    const entry = await find('entry');
    assert.equal(await driver.getText(entry), row.text);
    const xml = await driver.getPageSource();
    assert.ok(xml.includes('text="A𠮷😃"'));
    for (const query of ['//*[@text="A𠮷😃"]', '//android.widget.TextView[@text="A𠮷😃"]']) {
      const matches = await driver.findElOrEls('xpath', query, true);
      assert.deepEqual(
        matches.map((ref) => Object.values(ref)[0]),
        [entry],
      );
    }
  });
}

test('a tag and an exact attribute need no DOM', async () => {
  const tree = await fixture().driver.tree();
  const items = await locate(tree, 'xpath', '//android.widget.TextView[@text="Outside"]');
  assert.deepEqual(
    items.map((item) => item.id),
    ['outside'],
  );
  assert.ok(!tree.root.document);
  assert.equal(await locate(tree, 'xpath', '//android.widget.TextView[@text="Outside"]'), items);
});

test('scoped XPath reuses only the last isolated input and evaluates each expression', async () => {
  const tree = await fixture().driver.tree();
  const list = (await locate(tree, 'id', 'items'))[0];
  const row = (await locate(tree, 'id', 'entry'))[0];
  const first = await locate(tree, 'xpath', './/*', list);
  assert.deepEqual(first, [row]);
  const cached = tree.scopedDocument;
  assert.ok(cached);
  assert.notEqual(await locate(tree, 'xpath', './/*', list), first);
  assert.deepEqual(await locate(tree, 'xpath', '../*', list), [list]);
  assert.equal(tree.scopedDocument, cached);
  assert.deepEqual(await locate(tree, 'xpath', './/*', row), []);
  assert.equal(tree.scopedDocument?.root, row);
  assert.deepEqual(await locate(tree, 'xpath', './/*', list), [row]);
  assert.notEqual(tree.scopedDocument, cached);
});

test('scoped XPath drops the previous input when the view dump changes', async () => {
  const driver = new ApkSimDriver();
  const child = {class: 'Label', text: 'Before'};
  const root = {class: 'Panel', id: 'panel', children: [child]};
  driver.command = async () => Buffer.from(JSON.stringify({windows: [{root}]}));
  const panel = Object.values(await driver.findElOrEls('id', 'panel', false))[0];
  const find = () => driver.findElOrEls('xpath', './/Label[@text="Before"]', true, panel);
  assert.equal((await find()).length, 1);
  child.text = 'After';
  assert.deepEqual(await find(), []);
});

test('XPath distinguishes absent UA2 attributes from empty text', async () => {
  const {driver, find} = fixture();
  const xml = await driver.getPageSource();
  assert.doesNotMatch(xml, /(?:content-desc|resource-id)=""/);
  for (const key of ['content-desc', 'resource-id']) {
    assert.deepEqual(await driver.findElOrEls('xpath', '//*[@' + key + '=""]', true), []);
  }
  const items = await find('items');
  assert.equal(await driver.getAttribute('content-desc', items), 'null');
  assert.equal(await driver.getAttribute('text', items), '');
  const query = '//*[@resource-id="items" and not(@content-desc) and @text=""]';
  assert.equal((await driver.findElOrEls('xpath', query, true)).length, 1);
});

test('numeric resource placeholders are absent without losing Compose tags', async () => {
  const {driver, row} = fixture();
  delete row.id;
  row.resourceId = '#0x2';
  assert.doesNotMatch(await driver.getPageSource(), /#0x2/);
  assert.deepEqual(await driver.findElOrEls('id', '#0x2', true), []);
  row.testTag = 'choice';
  assert.equal((await driver.findElOrEls('id', 'choice', true)).length, 1);
});

test('custom RecyclerView rows use content to detect recycling', async () => {
  const {driver, find, list, row} = fixture();
  list.class = 'example.MyRecyclerView';
  list.virtual = false;
  const entry = await find('entry');
  assert.equal(await driver.getAttribute('scrollable', await find('items')), 'true');
  row.text = 'Replacement';
  await assert.rejects(driver.getText(entry), /stale/i);
});

test('limits XPath on the document and on scoped subtrees without rejecting literal text', async () => {
  const {driver, row} = fixture();
  row.text = '1 to 3';
  const tree = await driver.tree();
  for (const scope of [undefined, tree.all[0]]) {
    for (const query of [
      '//*[count(1 to 3) = 3]',
      '//*[count((1) (: test :) to (4)) = 4]',
      '//*[@text="' + 'a'.repeat(16384) + '"]',
    ]) {
      await assert.rejects(() => locate(tree, 'xpath', query, scope), {name: 'InvalidSelectorError'});
    }
    const literal = './/*[contains(@text,"1 to 3")]';
    assert.equal((await locate(tree, 'xpath', literal.padEnd(16384), scope)).length, 1);
    await assert.rejects(() => locate(tree, 'xpath', literal.padEnd(16385), scope), {name: 'InvalidSelectorError'});
  }
});

for (const expression of [
  'fontoxpath:evaluate("1 to 3", map{})',
  'Q{http://fontoxml.com/fontoxpath}evaluate("1 t" || "o 3", map{})',
  '"1 to 3" => fontoxpath:evaluate(map{})',
  '"1 to 3" => Q{http://fontoxml.com/fontoxpath}evaluate(map{})',
  'fontoxpath:evaluate#2("1 to 3", map{})',
  'function-lookup(xs:QName("fn:count"), 1)',
  'xs:QName("fn:count") => fn:function-lookup(1)',
  'function-lookup#2',
  'function-lookup(QName("http://fon" || "t" || "oxml.com/font" || "oxpath", "evaluate"), 2)("1 t" || "o 3", map{})',
]) {
  test('rejects dynamic XPath before constructing a DOM: ' + expression, async () => {
    const tree = await fixture().driver.tree();
    for (const scope of [undefined, tree.all[0]]) {
      await assert.rejects(() => locate(tree, 'xpath', '//*[exists(' + expression + ')]', scope), {
        name: 'InvalidSelectorError',
        message: /FontoXPath extensions/,
      });
    }
  });
}

test('allows standard function references and literal extension names', async () => {
  const {row, driver} = fixture();
  row.text = 'fontoxpath:evaluate function-lookup';
  const tree = await driver.tree();
  for (const query of [
    '//*[fn:contains(@text, "fontoxpath:evaluate function-lookup")]',
    '//*[@text => fn:contains("function-lookup")]',
    '//*[fn:contains#2(@text, "function-lookup")]',
  ]) {
    assert.equal((await locate(tree, 'xpath', query)).length, 1);
  }
});

test('Snapshot projection errors retain their original type', async () => {
  const tree = await fixture().driver.tree();
  const failure = new TypeError('view unavailable');
  Object.defineProperty(tree.root, 'children', {
    get() {
      throw failure;
    },
  });
  await assert.rejects(
    () => locate(tree, 'xpath', '//*[contains(string(@text),"to")]'),
    (err) => err === failure,
  );
});

test('zero implicit wait performs one lookup and preserves empty collection semantics', async () => {
  const {driver} = fixture();
  const tree = await driver.tree();
  let calls = 0;
  driver.tree = async () => {
    calls++;
    return tree;
  };
  driver.implicitWaitMs = 0;
  assert.deepEqual(await driver.findElOrEls('id', 'missing', true), []);
  assert.equal(calls, 1);
  await assert.rejects(driver.findElOrEls('id', 'missing', false), {name: 'NoSuchElementError'});
  assert.equal(calls, 2);
});

test('a failed lookup propagates the original error without retrying', async () => {
  const {driver} = fixture();
  const failure = new Error('socket closed');
  let calls = 0;
  driver.tree = async () => {
    calls++;
    throw failure;
  };
  driver.implicitWaitMs = 500;
  await assert.rejects(driver.findElOrEls('id', 'entry', true), (err) => err === failure);
  assert.equal(calls, 1);
});

test('XPath serializes different snapshots and reuses only the last input', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  let transfers = 0;
  const root = {
    tag: 'Panel',
    get attrs() {
      transfers++;
      return {};
    },
    index: 0,
    children: [],
  };
  const request = {root, selector: '//Panel', scoped: false};
  const other = {...request, root: {tag: 'Label', attrs: {}, index: 1, children: []}};
  const results = await Promise.all([request, request, other, request].map((query) => evaluator.run(query)));
  assert.deepEqual(
    results.map(({indices}) => indices),
    [[0], [0], [], [0]],
  );
  assert.equal(transfers, 2);
  await assert.rejects(evaluator.run({...request, selector: '//['}), {name: 'InvalidSelectorError'});
  assert.deepEqual((await evaluator.run(request)).indices, [0]);
});

test('closing the XPath evaluator cancels pending and queued work', async () => {
  const evaluator = new XPathEvaluator();
  const request = {root: {tag: 'Panel', attrs: {}, children: []}, selector: '//*', scoped: false};
  const pending = evaluator.run(request);
  const queued = evaluator.run(request);
  await Promise.resolve();
  evaluator.close();
  await assert.rejects(pending, /closed/);
  await assert.rejects(queued, /closed/);
  await assert.rejects(evaluator.run(request), /closed/);
});

test('literal conjunctions and scoped attribute lookups skip the evaluator', async () => {
  const tree = await fixture().driver.tree();
  const parent = (await locate(tree, 'id', 'items'))[0];
  const row = (await locate(tree, 'id', 'entry'))[0];
  const evaluator = new XPathEvaluator();
  evaluator.close();
  const query = '//*[@resource-id="entry" and @enabled="true"]';
  assert.deepEqual(await locate(tree, 'xpath', query, undefined, evaluator), [row]);
  assert.deepEqual(await locate(tree, 'xpath', '.' + query, parent, evaluator), [row]);
  assert.deepEqual(await locate(tree, 'xpath', '.' + query, row, evaluator), []);
  assert.deepEqual(await locate(tree, 'xpath', './/*[@text="Outside"]', parent, evaluator), []);
  assert.equal(tree.root.document, undefined);
  assert.equal(tree.scopedDocument, undefined);
});

test('XPath literals containing and or escaped quotes retain their meaning', async () => {
  const {row, driver} = fixture();
  row.text = "it's ready";
  const tree = await driver.tree();
  assert.equal((await locate(tree, 'xpath', "//*[@text='it''s ready' and @enabled='true']")).length, 1);
  assert.equal((await locate(tree, 'xpath', `//*[@text='a and @enabled="true"']`)).length, 0);
});

test('literal matches bypass the evaluator while regex syntax stays isolated', async () => {
  const {driver, row} = fixture();
  row.text = 'Outside\n';
  const tree = await driver.tree();
  const evaluator = new XPathEvaluator();
  evaluator.close();
  const query = '//*[matches(@text,"^Outside$")]';
  const matches = await locate(tree, 'xpath', query, undefined, evaluator);
  assert.deepEqual(
    matches.map((item) => item.id),
    ['outside'],
  );
  const list = (await locate(tree, 'id', 'items'))[0];
  assert.deepEqual(await locate(tree, 'xpath', '.' + query, list, evaluator), []);
  for (const pattern of ['^Out.*e$', 'Out|In', '[O]ut', 'Out\\w+', '(Out)', 'Out{1}']) {
    await assert.rejects(
      locate(tree, 'xpath', '//*[matches(@text,"' + pattern + '")]', undefined, evaluator),
      /closed/,
    );
  }
});

test('isolated regex filters preserve scope and subsequent DOM lookups', async () => {
  const tree = await fixture().driver.tree();
  const scope = (await locate(tree, 'id', 'items'))[0];
  for (const parent of [undefined, scope]) {
    const text = await locate(tree, 'xpath', './/*[matches(@text,"^A.*")]', parent);
    assert.deepEqual(
      text.map((x) => x.id),
      ['entry'],
    );
    const ids = await locate(tree, 'xpath', './/*[matches(@resource-id,"^en.*")]', parent);
    assert.deepEqual(ids, text);
    assert.deepEqual(await locate(tree, 'xpath', './/*[@enabled="true" and @resource-id="entry"][1]', parent), text);
  }
});

test('isolated filters preserve duplicates, empty attributes and invalid patterns', async () => {
  const {driver, row} = fixture();
  row.text = 'Outside';
  const tree = await driver.tree();
  const results = await locate(tree, 'xpath', '//*[matches(@text,"^Out.*")]');
  assert.deepEqual(
    results.map((item) => item.id),
    ['entry', 'outside'],
  );
  assert.equal((await locate(tree, 'xpath', '//*[matches(@missing,"^a*$")]')).length, tree.all.length);
  await assert.rejects(locate(tree, 'xpath', '//*[matches(@text,"[")]'), {name: 'InvalidSelectorError'});
});

test('regex reuse checks the pattern and each value across fresh snapshots', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  async function search(texts: string[], pattern: string) {
    const root = {class: 'Panel', children: texts.map((text, i) => ({class: 'Text', text, id: 'id' + i}))};
    const tree = snapshot({windows: [{root}]});
    const query = '//Text[matches(@text,"' + pattern + '")]';
    const found = await locate(tree, 'xpath', query, undefined, evaluator);
    return found.map((item) => item.id);
  }
  assert.deepEqual(await search(['a', 'b', 'a'], '^(a)$'), ['id0', 'id2']);
  assert.deepEqual(await search(['a', 'a', 'b'], '^(a)$'), ['id0', 'id1']);
  assert.deepEqual(await search(['b'], '^(a)$'), []);
  assert.deepEqual(await search(['b', 'a', 'a'], '^(a)$'), ['id1', 'id2']);
  assert.deepEqual(await search(['b', 'a', 'a'], '^(b)$'), ['id0']);
  assert.deepEqual(await search([], '['), []);
});

test('DOM updates preserve positions and rebuild after structural or attribute changes', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  const query = '//Text[normalize-space(string(@text))="yes" and not(@content-desc)]';
  async function lookup(children: View[]) {
    const tree = snapshot({windows: [{root: {class: 'Panel', children}}]});
    const found = await locate(tree, 'xpath', query, undefined, evaluator);
    return found.map((item) => item.id);
  }
  const a = {class: 'Text', id: 'a', text: 'yes'};
  const b = {class: 'Text', id: 'b', text: 'no'};
  assert.deepEqual(await lookup([a, b]), ['a']);
  assert.deepEqual(await lookup([b, a]), ['a']);
  assert.deepEqual(await lookup([b, {...a, desc: 'hidden'}]), []);
  assert.deepEqual(await lookup([b, a]), ['a']);
  assert.deepEqual(await lookup([b, {...a, class: 'Other'}]), []);
  assert.deepEqual(await lookup([a]), ['a']);
  assert.deepEqual(await lookup([a, {...b, text: 'yes'}]), ['a', 'b']);
  assert.deepEqual(await lookup([{class: 'Panel', children: [a]}]), ['a']);
});

test('bounded descendant predicates agree with serialized XPath on fresh snapshots', async () => {
  const evaluator = new XPathEvaluator();
  evaluator.close();
  const {driver, row} = fixture();
  const queries = [
    '//android.widget.TextView[contains(normalize-space(@text), "Row 3") and @resource-id = "entry"]',
    '//*[normalize-space(@missing)="" and starts-with(@text, "Row") and ends-with(@text,"x")]',
    '//*[@missing="" and @resource-id="entry"]',
    '//*[matches(@text,"^Row [0-9]+$")]',
    '//*[matches(@text,"^Row [0-9]*x$")]',
    '//*[matches(@text,"^Row [3]$")]',
    '//*[matches(@text,"^[A-Z]ow 3$") and @enabled="true"]',
    '//*[matches(normalize-space(@text),"^Row [0-9]+$") and @resource-id="entry"]',
    '//*[contains(@text,"a and b") and @resource-id="entry"]',
    '//*[lower-case(@text)="outside" and upper-case(@resource-id)="OUTSIDE"]',
    '//*[@resource-id="entry" and not(@enabled="false")]',
    '//*[@resource-id="entry" and not(@enabled="false" or @text="")]',
    '//*[not(@content-desc or @text="Outside") and @resource-id="entry"]',
    '//*[not(@missing="" or contains(@text,"a or b") or @content-desc)]',
    '//*[not(@text="Outside" or @text="Row 3") and not(@enabled="false" or @missing)]',
    '//*[not(starts-with(@text,"Row") or ends-with(@text,"x"))]',
    '//*[not(@content-desc) and @text]',
    '//*[not(@missing="") and not(contains(normalize-space(@text),"Row"))]',
    '//*[not(@text) and @class="hierarchy"]',
    '//*[not(@text="") and not(@text="Outside")]',
    '//*[not(matches(@text,"^Row [0-9]+$")) and @enabled="true"]',
    '(//*[@displayed="true" and starts-with(@text,"Row")])[1]',
    '(//*[@displayed="true"])[last()]',
    '(//*[contains(@text,"")])[2]',
    '(//*[contains(@text,"")])[1]',
  ];
  for (const text of ['Row 3', 'Row 30', 'Row 33x', 'Row x', 'Row 3\n', '\tRow\u00a0 3 ', 'Row \u0663', 'a and b']) {
    row.text = text;
    const tree = await driver.tree();
    const doc = new DOMParser().parseFromString(await driver.getPageSource(), 'application/xml');
    for (const query of queries) {
      const expected = (fontoxpath.evaluateXPathToNodes(query, doc as unknown as Node) as Element[])
        .filter((node) => node.parentNode?.nodeType !== 9)
        .map((node) => node.getAttribute('resource-id') ?? '');
      const found = await locate(tree, 'xpath', query, undefined, evaluator);
      assert.deepEqual(
        found.map((item) => item.id),
        expected,
        JSON.stringify({text, query}),
      );
    }
  }
});

test('compound predicates respect scope and delegate unsupported syntax intact', async () => {
  const evaluator = new XPathEvaluator();
  evaluator.close();
  const tree = await fixture().driver.tree();
  const list = (await locate(tree, 'id', 'items'))[0];
  const scoped = './/*[@resource-id="entry" and not(@enabled="false" or @text="")]';
  assert.equal((await locate(tree, 'xpath', scoped, list, evaluator)).length, 1);
  const query = './/*[contains(normalize-space(@text),"side") and @enabled="true"]';
  assert.deepEqual(await locate(tree, 'xpath', query, list, evaluator), []);
  assert.equal((await locate(tree, 'xpath', query, undefined, evaluator)).length, 1);
  for (const selector of [
    '//*[matches(@text,"^[z-a]$")]',
    '//*[matches(@text,"^A.*") and @enabled="true"]',
    '//*[contains(@text,"hi") or @enabled="false"]',
    '//*[contains(@text="x")]',
    '//*[@text,"x"]',
    '//*[not(@text="x"]',
    '//*[not(@text="x"))]',
    '//*[not(matches(@text,"^A.*"))]',
    '//*[not(@text="x" and @enabled="true")]',
    '//*[not(@text) or @enabled]',
    '//*[not(@text or @enabled]',
    '//*[not(@text or @enabled and @checked)]',
    '//*[not(@text or not(@enabled))]',
    '//*[not(@text or @enabled) or @checked]',
    '//*[not(@a or @b or @c or @d or @e or @f or @g or @h or @i)]',
    '//*[@text="x" and @enabled="true"][1]',
    '//*[normalize-space(@text)="x" and @enabled="true" and not(not(@checked))]',
  ]) {
    await assert.rejects(locate(tree, 'xpath', selector, undefined, evaluator), /closed/);
  }
});

test('starting XPath during a dump preserves transport errors and allows a later lookup', async (t) => {
  const {driver} = fixture();
  t.after(() => driver.deleteSession());
  const tree = driver.tree;
  const failure = new Error('could not fetch snapshot');
  driver.tree = async () => {
    throw failure;
  };
  const query = '//android.widget.TextView[not(@text="missing" or string(@resource-id)="entry")]';
  await assert.rejects(driver.findElOrEls('xpath', query, true), (err) => err === failure);
  driver.tree = tree;
  assert.equal((await driver.findElOrEls('xpath', query, true)).length, 1);
});

test('a prepared evaluator cannot start a query after session close', async () => {
  const evaluator = new XPathEvaluator();
  evaluator.prepare('//*', false);
  evaluator.close();
  evaluator.prepare('//*', false);
  await assert.rejects(
    evaluator.run({root: {tag: 'View', attrs: {}, children: []}, scoped: false, selector: '//*'}),
    /closed/,
  );
});

test('isolated XPath keeps wildcard order, identity and owner after named reads and changes', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  async function search(selector: string, text: string, id = 'a') {
    const root = {tag: 'Text', attrs: {index: '0', text, 'resource-id': id}, index: 0, children: []};
    return (await evaluator.run({root, selector, scoped: false})).indices;
  }
  const named = '//Text[@resource-id="a" and string(@text)="one"]';
  assert.deepEqual(await search(named, 'one'), [0]);
  assert.deepEqual(await search(named, 'two'), []);
  assert.deepEqual(await search('//Text[name(@*[1])="index" and @*[2] is @text]', 'two'), [0]);
  assert.deepEqual(await search('//Text/@text/parent::Text', 'two'), [0]);
  const wildcard = '//Text[@*="three"]';
  assert.deepEqual(await search(wildcard, 'two'), []);
  assert.deepEqual(await search(wildcard, 'three'), [0]);
  assert.deepEqual(await search(wildcard, 'four'), []);
  assert.deepEqual(await search(wildcard, 'four', 'three'), [0]);
});

test('an unread attribute change remains available to a later isolated query', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  async function search(selector: string, text: string, id = 'a') {
    const tree = snapshot({windows: [{root: {class: 'Text', text, id}}]});
    return (await locate(tree, 'xpath', selector, undefined, evaluator)).map((item) => item.view.text);
  }
  const byId = '//Text[string(@resource-id)="a"]';
  assert.deepEqual(await search(byId, 'one'), ['one']);
  assert.deepEqual(await search(byId, 'two'), ['two']);
  assert.deepEqual(await search('//Text[string(@text)="two"]', 'two'), ['two']);
  assert.deepEqual(await search(byId, 'two', 'b'), []);
  assert.deepEqual(await search(byId, 'two'), ['two']);
});

test('isolated results follow updated matches, changing scopes and rebuilt snapshots', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  const query = '//Text[string(@text)="hit"]';
  async function find(texts: string[], scoped = false) {
    const children = texts.map((text, i) => ({class: 'Text', id: 'row' + i, text}));
    const tree = snapshot({windows: [{root: {class: 'Panel', children}}]});
    return (await locate(tree, 'xpath', query, scoped ? tree.all[0] : undefined, evaluator)).map((node) => node.id);
  }
  assert.deepEqual(await find(['hit', 'miss']), ['row0']);
  assert.deepEqual(await find(['miss', 'hit']), ['row1']);
  assert.deepEqual(await find(['miss', 'hit'], true), ['row1']);
  assert.deepEqual(await find(['hit', 'hit']), ['row0', 'row1']);
  assert.deepEqual(await find(['miss']), []);
});
