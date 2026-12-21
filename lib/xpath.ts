/** Keep XPath parsing and evaluation outside the Appium process. */
import {fork} from 'node:child_process';

import {errors} from 'appium/driver.js';

/** XML-visible fields and the index into the parent's element list. */
export interface XPathNode {
  tag: string;
  attrs: Record<string, string>;
  index?: number;
  children: XPathNode[];
}

/** A single document or subtree lookup. */
export interface XPathRequest {
  root: XPathNode;
  selector: string;
  scoped: boolean;
}

interface Result {
  indices: number[];
  reusable: boolean;
}

/** Discard the evaluator after each lookup, including on timeout or heap exhaustion. */
export async function runXPath(request: XPathRequest, timeoutMs = 5000): Promise<Result> {
  const env = {...process.env};
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'NODE_OPTIONS') {
      delete env[key];
    }
  }
  const child = fork(new URL('./xpath-process.js', import.meta.url), [String(timeoutMs)], {
    execArgv: ['--max-old-space-size=256'],
    env,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    return await new Promise<Result>((resolve, reject) => {
      const fail = (message: string) => reject(new errors.InvalidSelectorError(message));
      timer = setTimeout(() => fail('XPath evaluation timed out'), timeoutMs);
      child.once('error', reject);
      child.once('exit', () => fail('XPath evaluator stopped before returning a result'));
      child.once('message', (reply: Result | {error: string}) => {
        if ('error' in reply) {
          fail(reply.error);
        } else {
          resolve(reply);
        }
      });
      child.send(request);
    });
  } finally {
    clearTimeout(timer);
    child.kill('SIGKILL');
  }
}
