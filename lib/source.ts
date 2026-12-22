/**
 * Builds a searchable native tree from a dump-views snapshot.
 * Keep visibility, bounds and attributes consistent across native locators,
 * XML and XPath. Cache derived data on the tree. The driver fetches fresh
 * snapshots, decides when to reuse a tree and tracks WebDriver element IDs.
 *
 * @module source
 */

import {errors} from 'appium/driver.js';

import {
  ATTRIBUTE_ALIASES,
  CLASS_NAMES,
  INVALID_XML,
  INVALID_XML_CHARS,
  NATIVE_STRATEGIES,
  MAX_XPATH_LENGTH,
  XML_ENTITIES,
  XML_ESCAPES,
} from './constants.js';
import {XPathEvaluator, type XPathNode} from './xpath.js';

/** Raw simulator view fields used to build the native hierarchy. */
export interface View {
  class: string;
  bounds?: number[];
  children?: View[];
  text?: string;
  desc?: string;
  id?: string;
  resourceId?: string;
  testTag?: string;
  [field: string]: unknown;
}
interface WindowDump {
  id?: number | string;
  name?: string;
  title?: string;
  packageName?: string;
  focused?: boolean;
  hasWindowFocus?: boolean;
  root: View;
}
interface Display {
  width: number;
  height: number;
  rotation: number;
}
interface Root {
  tag: string;
  children: Item[];
  display?: Display;
  document?: ReturnType<typeof prepareXPath>;
}
/** A visible node with clipped bounds and a path in the current snapshot. */
export interface Item extends Root {
  view: View;
  bounds?: number[];
  path: string;
  packageName: string;
  index: number;
  inList: boolean;
  cls: string;
  id: string;
}
/** A snapshot and its lazily computed XML, XPath input and lookup results. */
export type Tree = ReturnType<typeof snapshot> & {
  xml?: string;
  scopedDocument?: ReturnType<typeof prepareXPath> & {root: Item};
  lastXPath?: {selector: string; items: Item[]};
};
function clipped(bounds?: number[], parent?: number[]) {
  if (!bounds || !parent) {
    return bounds;
  }
  return [
    Math.max(bounds[0], parent[0]),
    Math.max(bounds[1], parent[1]),
    Math.min(bounds[2], parent[2]),
    Math.min(bounds[3], parent[3]),
  ];
}

/** ApkSim reports the concrete widget class, including AppCompat and Material editors. */
export function isEditor(cls: string) {
  return cls.endsWith('EditText') || cls.endsWith('AutoCompleteTextView');
}

// Custom RecyclerView subclasses also recycle rows. Never identify a
// different row by the same path and resource ID after a scroll.
function isList(cls: string) {
  return cls.endsWith('ListView') || cls.endsWith('RecyclerView') || cls.endsWith('GridView');
}

// The simulator omits scrollable for some Compose containers. Only infer it
// from overflow of the original bounds, before clipping to the parent.
function isScrollable(view: View) {
  if (view.scrollable != null) {
    return view.scrollable;
  }
  if (!view.bounds || !view.children?.length) {
    return false;
  }
  if (!view.virtual && !isList(view.class) && !view.class.endsWith('ScrollView')) {
    return false;
  }
  const [l, t, r, b] = view.bounds;
  return view.children.some((child) => {
    if (!child.bounds || child.shown === false) {
      return false;
    }
    const [x, y, right, bottom] = child.bounds;
    return x < l || y < t || right > r || bottom > b;
  });
}

function visit(
  view: View,
  parent: Root | Item,
  path: string,
  packageName: string,
  limit: number[] | undefined,
  all: Item[],
) {
  if (!view || view.shown === false || (view.visibility && view.visibility !== 'VISIBLE')) {
    return;
  }
  // Compose creates an empty interop host even when no Android Views are embedded.
  if (view.class === 'androidx.compose.ui.platform.AndroidViewsHandler' && !view.children?.length) {
    return;
  }
  const bounds = clipped(view.bounds, limit);
  if (bounds && (bounds[2] <= bounds[0] || bounds[3] <= bounds[1])) {
    return;
  }
  const cls = CLASS_NAMES.get(view.class) ?? view.class;
  const tag = /^[a-zA-Z_][\w.-]*$/.test(cls) ? cls : 'node';
  // dump-views emits #0x... for runtime IDs with no resource name.
  // UA2 leaves resource-id absent, including on dialog radio buttons.
  const resourceId = view.resourceId?.startsWith('#0x') ? undefined : view.resourceId;
  const item: Item = {
    view,
    inList: 'cls' in parent && (parent.inList || isList(parent.cls)),
    path,
    bounds,
    tag,
    children: [],
    index: parent.children.length,
    packageName,
    cls,
    id: resourceId || view.id || view.testTag || '',
  };
  parent.children.push(item);
  all.push(item);
  view.children?.forEach((child, i) => visit(child, item, path + '.' + i, packageName, bounds ?? limit, all));
}

interface WindowList {
  windows: WindowDump[];
  focusedWindow?: WindowDump['id'];
}

/** Find the focused window using its ID or the available focus flags. */
export function focusedWindow({windows, focusedWindow: id}: WindowList) {
  const active = id == null ? undefined : windows.find((window) => window.id === id);
  return active ?? windows.findLast((window) => window.focused || window.hasWindowFocus);
}

/** Collect visible screen records without constructing a DOM for native locators. */
export function snapshot(dump: WindowList & {display?: Display}, multi = false) {
  const {display, windows} = dump;
  const root: Root = {tag: 'hierarchy', children: [], display};
  const all: Item[] = [];
  const screen = display && [0, 0, display.width, display.height];
  const active = focusedWindow(dump) ?? windows.at(-1);
  const [packageName, activity] = (active?.title ?? active?.name ?? '').split('/');
  let activePath = '';
  const occurrences = new Map<string, number>();
  for (const window of windows.toReversed()) {
    const title = window.title ?? window.name ?? '';
    const pkg = window.packageName ?? (title.includes('/') ? title.split('/')[0] : '');
    // Window titles can repeat (e.g. a dialog over its activity).
    const windowKey = JSON.stringify([window.id, window.name ?? title, pkg]);
    const occurrence = occurrences.get(windowKey) ?? 0;
    occurrences.set(windowKey, occurrence + 1);
    if (!multi && window !== active) {
      continue;
    }
    const path = windowKey + ':' + occurrence;
    if (window === active) {
      activePath = path;
    }
    visit(window.root, root, path, pkg, screen, all);
  }
  return {
    root,
    all,
    activePath,
    packageName: active?.packageName ?? packageName,
    activity,
  };
}

function visibleText(view: View) {
  return view.password ? '' : (view.text ?? '');
}

function attributes(item: Root | Item): Record<string, unknown> {
  if (!('view' in item)) {
    const {width, height, rotation} = item.display ?? {};
    return {
      index: 0,
      class: 'hierarchy',
      rotation: rotation && rotation >= 90 ? rotation / 90 : rotation,
      width,
      height,
    };
  }
  const {view, cls, bounds, index, packageName, id} = item;
  const [x, y, r, b] = bounds ?? [];
  return {
    index,
    package: packageName,
    class: cls,
    text: visibleText(view),
    // UA2 omits absent IDs and descriptions. XPath [@attr] matches even
    // an empty string, which is still a valid value for @text.
    'resource-id': id || undefined,
    'content-desc': view.desc || undefined,
    checkable: view.checkable ?? view.checked != null,
    checked: view.checked ?? false,
    clickable: view.clickable ?? false,
    enabled: view.enabled ?? false,
    focusable: view.focusable ?? Boolean(view.virtual && view.clickable),
    focused: view.focused ?? false,
    'long-clickable': view.longClickable ?? (isEditor(cls) && !!view.enabled),
    password: view.password ?? false,
    scrollable: isScrollable(view),
    selected: view.selected ?? false,
    bounds: bounds ? '[' + x + ',' + y + '][' + r + ',' + b + ']' : '',
    displayed: true,
    'accessibility-focused': view.accessibilityFocused,
    'important-for-accessibility': view.importantForAccessibility,
    'screen-reader-focusable': view.screenReaderFocusable,
    'content-invalid': view.contentInvalid,
    'input-type': view.inputType,
    hint: view.hint,
    error: view.error,
  };
}

function xmlValue(value: unknown) {
  if (typeof value !== 'string') {
    return String(value);
  }
  return INVALID_XML.test(value) ? value.replace(INVALID_XML_CHARS, '') : value;
}

// XPath sees literal XML attributes without WebDriver aliases or null strings.
function xmlAttribute(item: Item, key: string) {
  // Skip building the full attribute map for frequent exact-match lookups.
  if (key === 'text') {
    return xmlValue(visibleText(item.view));
  }
  if (key === 'resource-id') {
    return item.id ? xmlValue(item.id) : null;
  }
  const attrs = attributes(item);
  return Object.hasOwn(attrs, key) && attrs[key] != null ? xmlValue(attrs[key]) : null;
}

/** Read a WebDriver attribute using UiAutomator2 aliases and value conventions. */
export function attribute(item: Item, name: string) {
  const normalized = name.toLowerCase();
  const key = ATTRIBUTE_ALIASES.get(normalized) ?? normalized;
  if (key === 'selection-start') {
    return String(item.view.selectionStart ?? null);
  }
  if (key === 'selection-end') {
    return String(item.view.selectionEnd ?? null);
  }
  const attrs = attributes(item);
  if (key === 'index' || !Object.hasOwn(attrs, key)) {
    throw new errors.UnknownCommandError('Unknown element attribute ' + name);
  }
  // UA2 returns the literal string "null" for absent optional attributes.
  return String(attrs[key] ?? null);
}

function escape(value: unknown) {
  return typeof value === 'string' ? value.replace(XML_ESCAPES, (c) => XML_ENTITIES[c] ?? '') : value;
}

/** Serialize directly to avoid building and traversing a second tree. */
export function serialize(item: Root): string {
  let xml = '<' + item.tag;
  const attrs = attributes(item);
  for (const key in attrs) {
    if (attrs[key] != null) {
      xml += ' ' + key + '="' + escape(attrs[key]) + '"';
    }
  }
  if (!item.children.length) {
    return xml + '/>';
  }
  return xml + '>' + item.children.map(serialize).join('') + '</' + item.tag + '>';
}

// Transfer only XML-visible data. Keep WebDriver element identities in the parent.
function prepareXPath(root: Root) {
  const items: Item[] = [];
  function project(item: Root | Item): XPathNode {
    const attrs: Record<string, string> = {};
    const fields = attributes(item);
    for (const key in fields) {
      const value = fields[key];
      if (value != null) {
        attrs[key] = xmlValue(value);
      }
    }
    const index = 'view' in item ? items.push(item) - 1 : undefined;
    return {tag: item.tag, attrs, index, children: item.children.map(project)};
  }
  return {node: project(root), items};
}

function xpathDocument(tree: Tree, context?: Item) {
  if (!context) {
    return (tree.root.document ??= prepareXPath(tree.root));
  }
  // Retain only the last isolated subtree. Its parent and siblings must stay out of scope.
  if (tree.scopedDocument?.root !== context) {
    tree.scopedDocument = {root: context, ...prepareXPath(context)};
  }
  return tree.scopedDocument;
}

// Only literal comparisons qualify. Leave escaped quotes, arbitrary expressions
// and absolute paths within an element context to the isolated XPath engine.
function exactMatches(tree: Tree, selector: string, context?: Item) {
  if (context && !selector.startsWith('.//')) {
    return;
  }
  const exact =
    /^\.?\/\/(\*|[a-zA-Z_][\w.-]*)\[@([a-z][a-z-]*)=(?:"([^"\r]*)"|'([^'\r]*)')(?: and @([a-z][a-z-]*)=(?:"([^"\r]*)"|'([^'\r]*)'))?\]$/.exec(
      selector,
    );
  if (!exact) {
    return;
  }
  const [, tag, first, double, single, second, secondDouble, secondSingle] = exact;
  const firstValue = double ?? single;
  const secondValue = secondDouble ?? secondSingle;
  const prefix = context && context.path + '.';
  return tree.all.filter(
    (item) =>
      (tag === '*' || item.tag === tag) &&
      (!prefix || item.path.startsWith(prefix)) &&
      xmlAttribute(item, first) === firstValue &&
      (!second || xmlAttribute(item, second) === secondValue),
  );
}

// Recognize one string predicate on a descendant step. Never compile a
// client pattern in Appium. Only plain text and optional anchors are local.
function stringPredicate(selector: string) {
  const match =
    /^\.?\/\/(\*|[a-zA-Z_][\w.-]*)\[(contains|starts-with|ends-with|matches)\(@([a-z][a-z-]*),[ \t]*(?:"([^"\r]*)"|'([^'\r]*)')\)\]$/.exec(
      selector,
    );
  if (!match) {
    return;
  }
  const [, tag, fn, attribute, double, single] = match;
  const pattern = double ?? single;
  const start = fn === 'starts-with' || (fn === 'matches' && pattern.startsWith('^'));
  const end = fn === 'ends-with' || (fn === 'matches' && pattern.endsWith('$'));
  const text = fn === 'matches' ? pattern.slice(start ? 1 : 0, end ? -1 : undefined) : pattern;
  if (fn === 'matches' && /[.*+?^{}$()|[\]\\]/.test(text)) {
    // The isolated engine needs only this attribute for the entire predicate.
    return {attribute, tag, pattern};
  }
  return {
    attribute,
    test(item: Item) {
      if (tag !== '*' && tag !== item.tag) {
        return false;
      }
      const value = xmlAttribute(item, attribute) ?? '';
      if (start) {
        return end ? value === text : value.startsWith(text);
      }
      return end ? value.endsWith(text) : value.includes(text);
    },
  };
}

async function locateByXPath(tree: Tree, selector: string, evaluator: XPathEvaluator, context?: Item) {
  if (selector.length > MAX_XPATH_LENGTH) {
    throw new errors.InvalidSelectorError('XPath exceeds ' + MAX_XPATH_LENGTH + ' UTF-16 code units');
  }
  if (!context && tree.lastXPath?.selector === selector) {
    return tree.lastXPath.items;
  }
  const indexed = !context && /^\(\/\/([a-zA-Z_][\w.-]*)\)\[([1-9]\d{0,8})\]$/.exec(selector);
  if (indexed && indexed[1] !== 'hierarchy') {
    let remaining = Number(indexed[2]);
    const item = tree.all.find((item) => item.tag === indexed[1] && --remaining === 0);
    return item ? [item] : [];
  }
  const predicate = selector.includes('(') ? stringPredicate(selector) : undefined;
  const prefix = context && context.path + '.';
  const test = predicate?.test;
  const exact =
    test && (!context || selector.startsWith('.//'))
      ? tree.all.filter((item) => (!prefix || item.path.startsWith(prefix)) && test(item))
      : exactMatches(tree, selector, context);
  if (exact) {
    if (!context) {
      tree.lastXPath = {selector, items: exact};
    }
    return exact;
  }
  if (predicate && predicate.pattern !== undefined && (!context || selector.startsWith('.//'))) {
    const {tag, attribute, pattern} = predicate;
    const candidates = tree.all.filter(
      (item) => (!prefix || item.path.startsWith(prefix)) && (tag === '*' || tag === item.tag),
    );
    if (!candidates.length && (context || (tag !== '*' && tag !== 'hierarchy'))) {
      return [];
    }
    const values = candidates.map((item) => xmlAttribute(item, attribute) ?? '');
    const result = await evaluator.run({selector, scoped: !!context, filter: {values, pattern}});
    const matches = result.indices.map((index) => candidates[index]);
    if (!context) {
      tree.lastXPath = {selector, items: matches};
    }
    return matches;
  }
  const {node, items} = xpathDocument(tree, context);
  const result = await evaluator.run({root: node, selector, scoped: !!context});
  const matches = result.indices.map((index) => items[index]);
  if (!context) {
    tree.lastXPath = result.reusable ? {selector, items: matches} : undefined;
  }
  return matches;
}

// Direct callers such as the replay benchmarks have no Appium session.
const standalone = new XPathEvaluator();

/** Find matching native nodes within a snapshot or an element subtree. */
export async function locate(tree: Tree, strategy: string, selector: string, context?: Item, evaluator = standalone) {
  if (!NATIVE_STRATEGIES.includes(strategy)) {
    throw new errors.InvalidSelectorError(strategy);
  }
  if (strategy === 'id' && !selector) {
    return [];
  }
  if (strategy === 'xpath') {
    return locateByXPath(tree, selector, evaluator, context);
  }

  const prefix = context && context.path + '.';
  return tree.all.filter((item) => {
    if (prefix && !item.path.startsWith(prefix)) {
      return false;
    }
    if (strategy === 'id') {
      return item.id === selector;
    }
    if (strategy === 'class name') {
      return item.cls === selector;
    }
    return item.view.desc === selector;
  });
}
