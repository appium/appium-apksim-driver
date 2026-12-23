/** Evaluate selectors in the session XPath process. */

import {DOMImplementation} from '@xmldom/xmldom';
import * as fontoxpath from 'fontoxpath';

import type {XPathRequest, XPathNode} from './xpath.js';

export function evaluate({root, selector, scoped}: XPathRequest) {
  const validated = validateXPath(selector);
  if (root) {
    documents.set(scoped, buildDocument(root));
  }
  const cached = documents.get(scoped);
  if (!cached) {
    throw new Error('Missing XPath document');
  }
  const {doc, records} = cached;
  const nodes = evaluateXPathToNodes(selector, scoped ? doc.documentElement : doc, facade);
  if (nodes.some((n) => n.nodeType !== 1)) {
    throw new Error('Expected view elements');
  }
  // Bound the IPC reply even when a sequence repeats the same element.
  if (nodes.length > 100_000) {
    throw new Error('XPath returned too many results');
  }
  const indices: number[] = [];
  for (const node of nodes) {
    const index = records.get(node);
    if (index !== undefined) {
      indices.push(index);
    }
  }
  if (!scoped && selector !== lastStableSelector && canReuseXPath(selector, validated)) {
    lastStableSelector = selector;
  }
  return {indices, reusable: !scoped && selector === lastStableSelector};
}

/** Exercise the parser and traversal without retaining the sample document. */
export function warmUp() {
  try {
    // Exercise both attribute types and the element-to-index mapping.
    const view = {tag: 'view', attrs: ['sample', 1], index: 0, children: []};
    evaluate({
      root: {tag: 'hierarchy', keys: ['text', 'enabled'], attrs: [], children: Array(32).fill(view)},
      selector: '//view[@enabled="true" and matches(@text, ".")]',
      scoped: false,
    });
  } finally {
    documents.clear();
    lastStableSelector = undefined;
  }
}

// Node exposes FontoXPath's CommonJS entry point through the default export.
const {domFacade, evaluateXPathToNodes, parseScript} = fontoxpath.default;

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

function buildDocument(root: XPathNode) {
  const doc = new DOMImplementation().createDocument(null, root.tag, null);
  const records = new Map<object, number>();
  let keys: string[] = [];
  function append(item: XPathNode, node: ReturnType<typeof doc.createElement>) {
    keys = item.keys ?? keys;
    for (let i = 0; i < item.attrs.length; i++) {
      const value = item.attrs[i];
      if (value != null) {
        node.setAttribute(keys[i], typeof value === 'number' ? (value ? 'true' : 'false') : value);
      }
    }
    if (item.index !== undefined) {
      records.set(node, item.index);
    }
    for (const child of item.children) {
      const element = doc.createElement(child.tag);
      node.appendChild(element);
      append(child, element);
    }
  }
  if (!doc.documentElement) {
    throw new Error('Missing XPath document element');
  }
  append(root, doc.documentElement);
  return {doc, records};
}

// Our hierarchy has no namespaces. Look up a named attribute directly instead
// of copying and filtering every attribute on each visited element.
const facade: fontoxpath.IDomFacade = Object.create(domFacade);

facade.getAllAttributes = (node, bucket) => {
  if (bucket?.startsWith('name-') && node.nodeType === 1) {
    const attr = (node as Element).getAttributeNode(bucket.slice(5));
    return attr ? [attr] : [];
  }
  return domFacade.getAllAttributes(node, bucket);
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
  return parseScript<Element>(selector, {}, doc as unknown as Document);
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

// Stability depends only on the expression, even when the snapshot changes.
let lastStableSelector: string | undefined;

// Keep the full document and only the most recent isolated subtree.
const documents = new Map<boolean, ReturnType<typeof buildDocument>>();
