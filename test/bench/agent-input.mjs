import {readFileSync} from 'node:fs';
import {basename} from 'node:path';

import {DOMParser} from '@xmldom/xmldom';
import {getEncoding} from 'js-tiktoken';

const encoding = getEncoding('o200k_base');
const tokens = (text) => encoding.encode(text).length;

function nodesOf(source) {
  if (source.trimStart().startsWith('<')) {
    const document = new DOMParser().parseFromString(source, 'application/xml');
    return Array.from(document.getElementsByTagName('*'))
      .slice(1)
      .map((node) => Object.fromEntries(Array.from(node.attributes, ({name, value}) => [name, value])));
  }

  const nodes = [];
  function visit(node) {
    nodes.push(node);
    node.children?.forEach(visit);
  }
  for (const window of JSON.parse(source)) {
    window.content.forEach(visit);
  }
  return nodes;
}

// Count local artifacts without printing screen text or sending it to a model.
for (const path of process.argv.slice(2)) {
  const source = readFileSync(path, 'utf8');
  const nodes = nodesOf(source);
  const tagged = nodes.filter((node) => node['resource-id']);
  const fixture = tagged.filter((node) => /^(editor|status|submit|list|row\d+)$/.test(node['resource-id']));
  const labels = (node) => [node['resource-id'], node.text ?? '', node['content-desc'] ?? ''];
  const summarize = (items) => items.map((node) => [...labels(node), node.bounds]);
  console.log(basename(path), {
    nodes: nodes.length,
    raw: tokens(source),
    labelsOnly: tokens(JSON.stringify(tagged.map(labels))),
    labelsOnlyFixture: tokens(JSON.stringify(fixture.map(labels))),
    withIds: tokens(JSON.stringify(summarize(tagged))),
    fixtureTags: fixture.length,
    fixtureOnly: tokens(JSON.stringify(summarize(fixture))),
  });
}
