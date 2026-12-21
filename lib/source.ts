/**
 * Builds a searchable native tree from a dump-views snapshot.
 * Keep visibility, bounds and attributes consistent across native locators,
 * XML and XPath. Cache derived data on the tree. The driver fetches fresh
 * snapshots, decides when to reuse a tree and tracks WebDriver element IDs.
 *
 * @module source
 */

import {DOMImplementation} from '@xmldom/xmldom';
import {errors} from 'appium/driver.js';
import fontoxpath, {type IDomFacade} from 'fontoxpath';

import {
  ATTRIBUTE_ALIASES,
  CLASS_NAMES,
  INVALID_XML,
  INVALID_XML_CHARS,
  NATIVE_STRATEGIES,
  MAX_XPATH_LENGTH,
  STABLE_XPATH_FUNCTIONS,
  XML_ENTITIES,
  XML_ESCAPES,
} from './constants.js';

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
  document?: ReturnType<typeof buildDocument>;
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
/** A snapshot and its lazily computed XML, DOM and lookup results. */
export type Tree = ReturnType<typeof snapshot> & {
  xml?: string;
  scopedDocument?: ReturnType<typeof buildDocument> & {root: Item};
  lastXPath?: {selector: string; items: Item[]; reusable?: boolean};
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

function buildDocument(root: Root) {
  const doc = new DOMImplementation().createDocument(null, root.tag, null);
  const records = new Map<object, Item>();
  function append(item: Root | Item, node: ReturnType<typeof doc.createElement>) {
    const attrs = attributes(item);
    for (const key in attrs) {
      if (attrs[key] != null) {
        node.setAttribute(key, xmlValue(attrs[key]));
      }
    }
    if ('view' in item) {
      records.set(node, item);
    }
    for (const child of item.children) {
      const element = doc.createElement(child.tag);
      node.appendChild(element);
      append(child, element);
    }
  }
  append(root, doc.documentElement!);
  return {doc, records};
}

// Our hierarchy has no namespaces. Look up a named attribute directly instead
// of copying and filtering every attribute on each visited element.
const facade: IDomFacade = Object.create(fontoxpath.domFacade);
facade.getAllAttributes = (node, bucket) => {
  if (bucket?.startsWith('name-') && node.nodeType === 1) {
    const attr = (node as Element).getAttributeNode(bucket.slice(5));
    return attr ? [attr] : [];
  }
  return fontoxpath.domFacade.getAllAttributes(node, bucket);
};

function xpathDocument(tree: Tree, context?: Item) {
  if (!context) {
    return (tree.root.document ??= buildDocument(tree.root));
  }
  // Retain only the last isolated subtree. Its parent and siblings must stay out of scope.
  if (tree.scopedDocument?.root !== context) {
    tree.scopedDocument = {root: context, ...buildDocument(context)};
  }
  return tree.scopedDocument;
}

function evaluateXPath(tree: Tree, selector: string, scope?: Item) {
  validateXPath(selector);
  const {doc, records} = xpathDocument(tree, scope);
  let nodes;
  try {
    const context = scope ? doc.documentElement : doc;
    // Evaluate directly so XPath 2 functions never pay for a failed XPath 1 pass.
    nodes = fontoxpath.evaluateXPathToNodes(selector, context, facade);
  } catch (err) {
    const cause = err as Error;
    throw new errors.InvalidSelectorError(cause.message, cause);
  }
  if (nodes.some((n) => n.nodeType !== 1)) {
    throw new errors.InvalidSelectorError('Expected view elements');
  }
  return nodes.filter((n) => records.has(n)).map((n) => records.get(n)!);
}

function validateXPath(selector: string) {
  // Ordinary paths need no extra parse. Inspect syntax rather than matching
  // literals, which may contain operator names or even complete XPath queries.
  if (!selector.includes('to') && !selector.includes(':') && !selector.includes('function-lookup')) {
    return;
  }
  let ast;
  try {
    ast = parseSelector(selector);
  } catch (err) {
    const cause = err as Error;
    throw new errors.InvalidSelectorError(cause.message, cause);
  }
  if (ast.getElementsByTagNameNS('*', 'rangeSequenceExpr').length) {
    throw new errors.InvalidSelectorError('XPath range expressions are unsupported');
  }
  // Dynamic evaluation could generate an unchecked selector at runtime.
  // Calls and named references use functionName. Arrow calls use EQName
  // and may carry only a prefix, without a resolved namespace URI.
  for (const name of ['functionName', 'EQName']) {
    for (const fn of Array.from(ast.getElementsByTagNameNS('*', name))) {
      if (
        fn.textContent === 'function-lookup' ||
        fn.getAttribute('xqx:prefix') === 'fontoxpath' ||
        fn.getAttribute('xqx:URI') === 'http://fontoxml.com/fontoxpath'
      ) {
        throw new errors.InvalidSelectorError('FontoXPath extensions and function-lookup are unsupported');
      }
    }
  }
}

function parseSelector(selector: string) {
  const doc = new DOMImplementation().createDocument(null, 'query', null);
  return fontoxpath.parseScript<Element>(selector, {}, doc as unknown as Document);
}

function canReuseXPath(selector: string) {
  if (selector.includes('#') || selector.includes('=>')) {
    return false;
  }
  if (!selector.includes('(')) {
    return true;
  }
  try {
    const ast = parseSelector(selector);
    const functions = ast.getElementsByTagNameNS('*', 'functionName');
    return Array.from(functions).every(
      (fn) =>
        fn.getAttribute('xqx:URI') === 'http://www.w3.org/2005/xpath-functions' &&
        STABLE_XPATH_FUNCTIONS.has(fn.textContent ?? ''),
    );
  } catch {
    // Cache analysis must never change whether a valid lookup succeeds.
    return false;
  }
}

function locateByXPath(tree: Tree, selector: string, context?: Item) {
  if (selector.length > MAX_XPATH_LENGTH) {
    throw new errors.InvalidSelectorError('XPath exceeds ' + MAX_XPATH_LENGTH + ' UTF-16 code units');
  }
  if (context) {
    return evaluateXPath(tree, selector, context);
  }

  const last = tree.lastXPath;
  if (last?.selector === selector) {
    last.reusable ??= canReuseXPath(selector);
    if (last.reusable) {
      return last.items;
    }
    return evaluateXPath(tree, selector);
  }

  // An exact attribute match needs no XML DOM. Complex expressions use the XPath engine.
  const exact = /^\/\/(\*|[a-zA-Z_][\w.-]*)\[@([a-z][a-z-]*)=(?:"([^"]*)"|'([^']*)')\]$/.exec(selector);
  if (exact) {
    const [, tag, name, quoted, singleQuoted] = exact;
    const value = quoted ?? singleQuoted;
    const items = tree.all.filter((item) => (tag === '*' || item.tag === tag) && xmlAttribute(item, name) === value);
    tree.lastXPath = {selector, items, reusable: true};
    return items;
  }

  const items = evaluateXPath(tree, selector);
  tree.lastXPath = {selector, items};
  return items;
}

/** Find matching native nodes within a snapshot or an element subtree. */
export function locate(tree: Tree, strategy: string, selector: string, context?: Item) {
  if (!NATIVE_STRATEGIES.includes(strategy)) {
    throw new errors.InvalidSelectorError(strategy);
  }
  if (strategy === 'id' && !selector) {
    return [];
  }
  if (strategy === 'xpath') {
    return locateByXPath(tree, selector, context);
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
