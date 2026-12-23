import assert from 'node:assert/strict';
import type {ChildProcess} from 'node:child_process';
import {after, test} from 'node:test';
import {setImmediate} from 'node:timers/promises';

import {DOMParser} from '@xmldom/xmldom';
import fontoxpath from 'fontoxpath';

import {ApkSimDriver} from '../../lib/driver.js';
import {locate as locateInTree, snapshot, type Item, type Tree, type View} from '../../lib/source.js';
import {XPathEvaluator} from '../../lib/xpath.js';

const standalone = new XPathEvaluator();
after(() => standalone.close());

function locate(tree: Tree, strategy: string, selector: string, context?: Item, evaluator = standalone) {
  return locateInTree(tree, strategy, selector, context, evaluator);
}

function xpathChild(evaluator: XPathEvaluator) {
  return (evaluator as unknown as {child?: ChildProcess}).child;
}

test('native sessions prepare one XPath child and release it on deletion', async (t) => {
  const driver = new ApkSimDriver();
  t.after(() => driver.deleteSession());
  driver.command = async () => Buffer.from('pong');
  await driver.createSession({
    alwaysMatch: {platformName: 'Android', 'appium:apksimInstance': 'test'},
    firstMatch: [{}],
  });
  await setImmediate();
  const evaluator = (driver as unknown as {xpath: XPathEvaluator}).xpath;
  const child = xpathChild(evaluator);
  assert.ok(child);
  const request = {root: {tag: 'Panel', attrs: [], index: 0, children: []}, selector: '//Panel', scoped: false};
  assert.deepEqual((await evaluator.run(request)).indices, [0]);
  assert.equal(xpathChild(evaluator), child);
  await driver.deleteSession();
  assert.equal(child.killed, true);
});

test('closing before scheduled XPath startup skips the fork', async () => {
  const evaluator = new XPathEvaluator();
  evaluator.prepare();
  evaluator.close();
  await setImmediate();
  assert.equal(xpathChild(evaluator), undefined);
});

test('a timed-out XPath leaves the next evaluation usable', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  const request = {root: {tag: 'Panel', attrs: [], index: 0, children: []}, selector: '//Panel', scoped: false};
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

test('optional native attributes support UiAutomator2 names and preserve existing XPath selectors', async (t) => {
  const {driver, row, find} = fixture();
  t.after(() => driver.deleteSession());
  const entry = await find('entry');
  const aliases = {
    accessibilityFocused: 'false',
    importantForAccessibility: 'true',
    inputType: '0',
    contentInvalid: 'true',
    errorText: 'Invalid date',
  };
  for (const name of Object.keys(aliases)) {
    assert.equal(await driver.getAttribute(name, entry), 'null', name);
  }
  assert.doesNotMatch(await driver.getPageSource(), /a11y-(focused|important)=/);
  Object.assign(row, {
    accessibilityFocused: false,
    importantForAccessibility: true,
    inputType: 0,
    contentInvalid: true,
    error: 'Invalid date',
  });
  for (const [name, value] of Object.entries(aliases)) {
    assert.equal(await driver.getAttribute(name, entry), value, name);
  }
  const xml = await driver.getPageSource();
  for (const [name, value] of Object.entries({
    'a11y-focused': 'false',
    'a11y-important': 'true',
    'accessibility-focused': 'false',
    'important-for-accessibility': 'true',
  })) {
    assert.ok(xml.includes(`${name}="${value}"`), name);
    assert.equal(await driver.getAttribute(name, entry), value, name);
    assert.equal((await driver.findElOrEls('xpath', `//*[@${name}="${value}"]`, true)).length, 1, name);
  }
});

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
  '//*[@resource-id="entry" and not(@enabled="false")]',
  '//*[@resource-id="entry" and not(@content-desc="" or @text="Outside")]',
  '//*[@resource-id="outside" and not(@enabled="false" or @text="Outside")]',
  '//*[@resource-id="entry" and not(@enabled="true" or @text="Outside")]',
  '//*[@content-desc="" and @enabled="true"]',
  '//*[@text="Outside" or @resource-id="entry"]',
  '//*[@displayed="true"]',
  '//*[@resource-id="items"]/*',
  '//*[contains(@text,"B")]',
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
    () => locate(tree, 'xpath', '//*[contains(@text,"to")]'),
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
      return [];
    },
    index: 0,
    children: [],
  };
  const request = {root, selector: '//Panel', scoped: false};
  const other = {...request, root: {tag: 'Label', attrs: [], index: 1, children: []}};
  const results = await Promise.all([request, request, other, request].map((query) => evaluator.run(query)));
  assert.deepEqual(
    results.map(({indices}) => indices),
    [[0], [0], [], [0]],
  );
  assert.equal(transfers, 2);
  const selector = 'error((), "' + 'x'.repeat(2048) + '")';
  await assert.rejects(evaluator.run({...request, selector}), (err: Error) => {
    assert.equal(err.name, 'InvalidSelectorError');
    assert.match(err.message, /FOER0000/);
    assert.ok(err.message.length <= 1024);
    return true;
  });
  assert.deepEqual((await evaluator.run(request)).indices, [0]);
});

test('alternating full and scoped XPath transfers each document only once', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  let transfers = 0;
  function query(index: number, scoped: boolean) {
    const root = {
      tag: 'Panel',
      get attrs() {
        transfers++;
        return [];
      },
      index,
      children: [],
    };
    return {root, scoped, selector: '//Panel'};
  }
  const full = query(0, false);
  const first = query(1, true);
  const second = query(2, true);
  for (const request of [full, first, full, first, second, full, second]) {
    assert.deepEqual((await evaluator.run(request)).indices, [request.root.index]);
  }
  assert.equal(transfers, 3);
});

test('closing the XPath evaluator cancels pending and queued work', async () => {
  const evaluator = new XPathEvaluator();
  const request = {root: {tag: 'Panel', attrs: [], children: []}, selector: '//*', scoped: false};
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

test('stable XPath analysis never reuses results across documents or scopes', async (t) => {
  const evaluator = new XPathEvaluator();
  t.after(() => evaluator.close());
  const root = {tag: 'Panel', keys: ['text'], attrs: ['one'], index: 0, children: []};
  const selector = '//Panel[matches(@text, "^one$")]';
  assert.deepEqual(await evaluator.run({root, selector, scoped: false}), {indices: [0], reusable: true});
  const changed = {...root, attrs: ['two']};
  assert.deepEqual(await evaluator.run({root: changed, selector, scoped: false}), {indices: [], reusable: true});
  assert.equal((await evaluator.run({root, selector, scoped: true})).reusable, false);
});

test('compact XPath attributes preserve gaps, ordering and types across sibling views', async () => {
  const children = [
    {class: 'Text', text: '', enabled: false},
    {class: 'Text', text: '0', enabled: true, desc: '1', error: 'last'},
  ];
  const tree = snapshot({windows: [{root: {class: 'Panel', children}}, {root: {class: 'Other'}}]}, true);
  const first = 'Text[@text="" and not(@content-desc) and @enabled="false" and not(@error)]';
  const second =
    'Text[@text="0" and @enabled="true" and @content-desc="1" and name(@*[last()])="error" and @error="last"]';
  const scope = tree.all.find((item) => item.tag === 'Panel')!;
  for (const context of [undefined, scope]) {
    const prefix = context ? './/' : '//';
    const result = await locate(tree, 'xpath', prefix + first + ' | ' + prefix + second, context);
    assert.deepEqual(
      result.map((item) => item.view.text),
      ['', '0'],
    );
  }
  assert.equal((await locate(tree, 'xpath', '//Other[@class="Other" and @text=""]')).length, 1);
});

test('named descendant paths skip the evaluator and preserve document order and scope', async () => {
  const tree = await fixture().driver.tree();
  const parent = (await locate(tree, 'id', 'items'))[0];
  const evaluator = new XPathEvaluator();
  evaluator.close();
  const query = '//android.widget.TextView';
  const rows = await locate(tree, 'xpath', query, undefined, evaluator);
  assert.deepEqual(
    rows.map((item) => item.id),
    ['entry', 'outside'],
  );
  assert.deepEqual(await locate(tree, 'xpath', '.' + query, parent, evaluator), [rows[0]]);
  assert.deepEqual(await locate(tree, 'xpath', '.' + query, rows[0], evaluator), []);
  assert.deepEqual(await locate(tree, 'xpath', '//hierarchy', undefined, evaluator), []);
  await assert.rejects(locate(tree, 'xpath', query, parent, evaluator), /closed/);
  await assert.rejects(locate(tree, 'xpath', query + '[1]', undefined, evaluator), /closed/);
});
