/** The process contains fatal V8 errors. Its main thread stays free to
 * enforce the deadline even if the parent exits during a synchronous query.
 */
import {Worker} from 'node:worker_threads';

import type {XPathRequest} from './xpath.js';

function stop() {
  process.kill(process.pid, 'SIGKILL');
}

const worker = new Worker(new URL('./xpath-evaluator.js', import.meta.url));
let deadline: NodeJS.Timeout | undefined;
process.once('disconnect', stop);
worker.once('error', stop);
worker.once('exit', stop);
process.on('message', ({timeoutMs, ...request}: XPathRequest & {timeoutMs: number}) => {
  deadline = setTimeout(stop, timeoutMs);
  worker.postMessage(request);
});
worker.on('message', (reply) => {
  clearTimeout(deadline);
  process.send?.(reply);
});
