// Compare the same Compose screen across real sessions. Android's window
// decorations and anonymous wrappers differ between renderers.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

import {DOMParser} from '@xmldom/xmldom';

const tags = ['status', 'editor', 'submit', 'list', 'row0', 'row1', 'row2', 'row3', 'row4', 'row5', 'row6'];
// dump-views does not expose these accessibility and window details.
const ua2Only = new Set([
  'a11y-important',
  'screen-reader-focusable',
  'drawing-order',
  'showing-hint',
  'text-entry-key',
  'dismissable',
  'a11y-focused',
  'heading',
  'live-region',
  'context-clickable',
  'content-invalid',
  'window-id',
]);

function screen(path) {
  const xml = readFileSync(path, 'utf8');
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  const nodes = [];
  function visit(node, parent) {
    const id = node.getAttribute('resource-id');
    if (id && !id.startsWith('android:')) {
      const attrs = Object.fromEntries(Array.from(node.attributes, ({name, value}) => [name, value]));
      nodes.push({id, parent, name: node.tagName, attrs});
      parent = id;
    }
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === 1) {
        visit(child, parent);
      }
    }
  }
  visit(root, null);
  assert.deepEqual(
    nodes.map(({id}) => id),
    tags,
    path,
  );
  return {nodes, display: ['width', 'height', 'rotation'].map((key) => root.getAttribute(key))};
}

const [reference, ...candidates] = process.argv.slice(2);
assert.ok(candidates.length, 'Expected UiAutomator2 XML followed by ApkSim XML');
const expected = screen(reference);
for (const path of candidates) {
  const actual = screen(path);
  assert.deepEqual(actual.display, expected.display, path);
  for (const [index, node] of actual.nodes.entries()) {
    const ua2 = expected.nodes[index];
    const attrs = {...ua2.attrs};
    for (const key of ua2Only) {
      if (!Object.hasOwn(node.attrs, key)) {
        delete attrs[key];
      }
    }
    assert.deepEqual(node, {...ua2, attrs}, path + ' tag ' + node.id);
  }
  console.log(path, tags.length, 'tags match UiAutomator2');
}
