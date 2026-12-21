/** The process contains fatal V8 errors. Its main thread stays free to
 * enforce the deadline even if the parent exits during a synchronous query.
 */
import {Worker} from 'node:worker_threads';

function stop() {
  process.kill(process.pid, 'SIGKILL');
}

setTimeout(stop, Number(process.argv[2]));
process.once('disconnect', stop);
process.once('message', (workerData) => {
  const worker = new Worker(new URL('./xpath-evaluator.js', import.meta.url), {workerData});
  worker.once('error', stop);
  worker.once('message', (reply) => process.send?.(reply));
});
