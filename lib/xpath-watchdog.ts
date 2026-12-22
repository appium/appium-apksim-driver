import {parentPort} from 'node:worker_threads';

let deadline: NodeJS.Timeout | undefined;
parentPort?.on('message', (timeoutMs: number | null) => {
  clearTimeout(deadline);
  if (timeoutMs != null) {
    deadline = setTimeout(() => process.kill(process.pid, 'SIGKILL'), timeoutMs);
  }
});
