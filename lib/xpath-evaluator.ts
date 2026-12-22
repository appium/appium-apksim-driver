/** Evaluate selectors in the session XPath process. */
import {DOMImplementation} from '@xmldom/xmldom';
import fontoxpath, {type IDomFacade} from 'fontoxpath';

import type {XPathRequest, XPathNode} from './xpath.js';

const STABLE_XPATH_FUNCTIONS = new Set([
  'contains',
  'starts-with',
  'ends-with',
  'matches',
  'lower-case',
  'upper-case',
  'normalize-space',
  'position',
  'last',
  'not',
  'count',
  'string',
]);

const fields = new WeakMap<object, {values: XPathNode['attrs']; ordered?: Attr[]}>();

function buildDocument(root: XPathNode) {
  const doc = new DOMImplementation().createDocument(null, root.tag, null);
  const records = new Map<object, number>();
  const elements: ReturnType<typeof doc.createElement>[] = [];
  function append(item: XPathNode, node: ReturnType<typeof doc.createElement>) {
    elements.push(node);
    fields.set(node, {values: item.attrs});
    if (item.index !== undefined) {
      records.set(node, item.index);
    }
    for (const child of item.children) {
      const element = doc.createElement(child.tag);
      node.appendChild(element);
      append(child, element);
    }
  }
  append(root, doc.documentElement!);
  return {doc, records, elements};
}

// Most selectors inspect one or two fields per element. Create real Attr
// nodes on demand so attribute identity and parent axes remain intact.
function attribute(element: Element, attrs: XPathNode['attrs'], key: string) {
  if (!Object.hasOwn(attrs, key)) {
    return null;
  }
  const existing = element.getAttributeNode(key);
  if (existing) {
    return existing;
  }
  element.setAttribute(key, attrs[key]);
  return element.getAttributeNode(key);
}

const facade: IDomFacade = Object.create(fontoxpath.domFacade);
facade.getAttribute = (node, key) => {
  const data = fields.get(node);
  return data
    ? (attribute(node as Element, data.values, key)?.value ?? null)
    : fontoxpath.domFacade.getAttribute(node, key);
};
facade.getAllAttributes = (node, bucket) => {
  const data = fields.get(node);
  if (!data) {
    return fontoxpath.domFacade.getAllAttributes(node, bucket);
  }
  const element = node as Element;
  if (bucket?.startsWith('name-')) {
    const attr = attribute(element, data.values, bucket.slice(5));
    return attr ? [attr] : [];
  }
  // Named reads can occur out of order. Wildcards must follow the snapshot.
  const all = (data.ordered ??= Object.keys(data.values).map((key) => attribute(element, data.values, key)!));
  // All attributes have the same type buckets. Name lookups returned above.
  return !bucket || bucket === 'type-2' || bucket === 'type-1-or-type-2' ? all.slice() : [];
};

function validateXPath(selector: string) {
  // Ordinary paths need no extra parse. Inspect syntax rather than matching
  // literals, which may contain operator names or even complete XPath queries.
  if (!selector.includes('to') && !selector.includes(':') && !selector.includes('function-lookup')) {
    return;
  }
  const ast = parseSelector(selector);
  if (ast.getElementsByTagNameNS('*', 'rangeSequenceExpr').length) {
    throw new Error('XPath range expressions are unsupported');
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
        throw new Error('FontoXPath extensions and function-lookup are unsupported');
      }
    }
  }
  return ast;
}

function parseSelector(selector: string) {
  const doc = new DOMImplementation().createDocument(null, 'query', null);
  return fontoxpath.parseScript<Element>(selector, {}, doc as unknown as Document);
}

function canReuseXPath(selector: string, validated?: Element) {
  if (selector.includes('#') || selector.includes('=>')) {
    return false;
  }
  if (!selector.includes('(')) {
    return true;
  }
  try {
    const ast = validated ?? parseSelector(selector);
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

let cached: ReturnType<typeof buildDocument> | undefined;
let last: {selector: string; indices: number[]} | undefined;
// Only syntax analysis is independent of the current document and time.
let analyzed: {selector: string; stable: boolean} | undefined;

export function evaluate({changes, root, selector, scoped}: XPathRequest) {
  const validated = analyzed?.selector === selector ? undefined : validateXPath(selector);
  if (root) {
    last = undefined;
    cached = buildDocument(root);
  }
  if (!cached) {
    throw new Error('Missing XPath document');
  }
  if (changes) {
    for (const [position, key, value] of changes) {
      const element = cached.elements[position];
      const attrs = fields.get(element);
      if (!attrs) {
        throw new Error('Missing XPath attributes');
      }
      attrs.values[key] = value;
      if (element.hasAttribute(key)) {
        // Materialized attributes include every value read through the facade.
        // A change to one of them can invalidate the last stable result.
        last = undefined;
        element.setAttribute(key, value);
      }
    }
  }
  if (!scoped && last?.selector === selector) {
    return {indices: last.indices, reusable: true};
  }
  last = undefined;
  const {doc, records} = cached;
  const nodes = fontoxpath.evaluateXPathToNodes(selector, scoped ? doc.documentElement : doc, facade);
  if (nodes.some((n) => n.nodeType !== 1)) {
    throw new Error('Expected view elements');
  }
  // Bound the IPC reply even when a sequence repeats the same element.
  if (nodes.length > 100_000) {
    throw new Error('XPath returned too many results');
  }
  const indices = nodes.filter((n) => records.has(n)).map((n) => records.get(n)!);
  if (!scoped && analyzed?.selector !== selector) {
    analyzed = {selector, stable: canReuseXPath(selector, validated)};
  }
  const reusable = !scoped && analyzed?.stable === true;
  if (reusable) {
    last = {selector, indices};
  }
  return {indices, reusable};
}
