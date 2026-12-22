/** Run queries in a disposable process. Its watchdog remains responsive even
 * if evaluation blocks the event loop and Appium disconnects.
 */
import {createRequire} from 'node:module';
import {Worker} from 'node:worker_threads';

import type {XPathRequest} from './xpath.js';

// xspattern 3.1 does not expose its declarations through package exports.
// Load the same CommonJS entry point as FontoXPath.
type Matcher = (value: string) => boolean;
const {compile}: {compile(pattern: string, options: {language: 'xpath'}): Matcher} = createRequire(import.meta.url)(
  'xspattern',
);

function stop() {
  process.kill(process.pid, 'SIGKILL');
}

const watchdog = new Worker(new URL('./xpath-watchdog.js', import.meta.url));
process.once('disconnect', stop);
watchdog.once('error', stop);
watchdog.once('exit', stop);

// Start loading the DOM engine while the driver fetches the first snapshot.
if (process.argv[2] === 'dom') {
  void import('./xpath-evaluator.js').catch(stop);
}

// Keep only the last filter. Adjacent snapshots often differ in a single
// row. Reuse a match only for an identical input at the same position.
let previous: {pattern: string; matches: Matcher; values: string[]; hits: boolean[]} | undefined;
function filterValues({values, pattern}: NonNullable<XPathRequest['filter']>) {
  if (previous?.pattern !== pattern) {
    try {
      previous = {pattern, matches: compile(pattern, {language: 'xpath'}), values: [], hits: []};
    } catch (err) {
      throw new Error('FORX0002: ' + String(err), {cause: err});
    }
  }
  const hits: boolean[] = [];
  const indices: number[] = [];
  for (let i = 0; i < values.length; i++) {
    hits[i] = previous.values[i] === values[i] ? previous.hits[i] : previous.matches(values[i]);
    if (hits[i]) {
      if (indices.length === 100_000) {
        throw new Error('XPath returned too many results');
      }
      indices.push(i);
    }
  }
  previous.values = values;
  previous.hits = hits;
  return indices;
}

process.on('message', async (request: XPathRequest & {timeoutMs: number}) => {
  watchdog.postMessage(request.timeoutMs);
  try {
    const reply = request.filter
      ? {indices: filterValues(request.filter), reusable: !request.scoped}
      : (await import('./xpath-evaluator.js')).evaluate(request);
    process.send?.(reply);
  } catch (err) {
    process.send?.({error: String((err as Error).message).slice(0, 1024)});
  } finally {
    watchdog.postMessage(null);
  }
});
