/** Run queries in a disposable process. Its watchdog remains responsive even
 * if evaluation blocks the event loop and Appium disconnects.
 */
import {Worker} from 'node:worker_threads';

import {evaluate, warmUp} from './xpath-evaluator.js';
import type {XPathRequest} from './xpath.js';

function stop() {
  process.kill(process.pid, 'SIGKILL');
}

const watchdog = new Worker(new URL('./xpath-watchdog.js', import.meta.url));
process.once('disconnect', stop);
watchdog.once('error', stop);
watchdog.once('exit', stop);

// Prime the parser and traversal only when startup has a head start.
// A request already waiting on IPC should go straight to evaluation.
const warmup = setTimeout(warmUp, 20);

process.on('message', (request: XPathRequest & {timeoutMs: number}) => {
  clearTimeout(warmup);
  watchdog.postMessage(request.timeoutMs);
  try {
    const reply = evaluate(request);
    process.send?.(reply);
  } catch (err) {
    process.send?.({error: String((err as Error).message).slice(0, 1024)});
  } finally {
    watchdog.postMessage(null);
  }
});
