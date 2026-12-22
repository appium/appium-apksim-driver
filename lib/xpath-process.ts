/** Run queries in a disposable process. Its watchdog remains responsive even
 * if evaluation blocks the event loop and Appium disconnects.
 */
import {Worker} from 'node:worker_threads';

import {compile} from 'xspattern';

import type {XPathRequest} from './xpath.js';

type Matcher = ReturnType<typeof compile>;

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

// Retain only values from the last request for the current pattern. Values
// can move between rows while scrolling, or occur more than once in a dump.
let previous: {pattern: string; matches: Matcher; hits: Map<string, boolean>} | undefined;
function filterValues({values, pattern}: NonNullable<XPathRequest['filter']>) {
  if (previous?.pattern !== pattern) {
    try {
      previous = {pattern, matches: compile(pattern, {language: 'xpath'}), hits: new Map()};
    } catch (err) {
      throw new Error('FORX0002: ' + String(err), {cause: err});
    }
  }
  const hits = new Map<string, boolean>();
  const indices: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    const match = hits.get(value) ?? previous.hits.get(value) ?? previous.matches(value);
    hits.set(value, match);
    if (match) {
      if (indices.length === 100_000) {
        throw new Error('XPath returned too many results');
      }
      indices.push(i);
    }
  }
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
