import assert from 'node:assert/strict';
import {test} from 'node:test';

import {analyzeCommits} from '@semantic-release/commit-analyzer';

import config from '../release.config.mjs';

const [, options] = config.plugins.find(([name]) => name === '@semantic-release/commit-analyzer');

for (const [message, expected] of [
  ['fix: handle a missing window', 'patch'],
  ['feat: support a new capability', 'minor'],
  ['fix(session)!: remove an obsolete capability', 'minor'],
  ['chore: update dependencies\n\nBREAKING CHANGE: require a newer CLI', 'minor'],
  ['perf: reduce polling overhead', 'patch'],
  ['revert: undo the previous change', 'patch'],
  ['revert(session): restore the previous timeout', 'patch'],
  ['refactor: simplify session setup', 'patch'],
  ['chore: update dependencies', 'patch'],
  ['test: cover timeouts', null],
  ['ci: update the runner', null],
  ['docs: update examples', null],
]) {
  test(`release type for ${message.split('\n')[0]}`, async () => {
    const type = await analyzeCommits(options, {commits: [{message}], logger: {log() {}}});
    assert.equal(type, expected);
  });
}

test('the highest applicable increment wins', async () => {
  const commits = [
    {message: 'fix: handle a timeout'},
    {message: 'feat: support a new locator'},
    {message: 'chore: update dependencies'},
  ];
  assert.equal(await analyzeCommits(options, {commits, logger: {log() {}}}), 'minor');
});
