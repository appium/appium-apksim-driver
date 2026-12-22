/** Keep XPath parsing and evaluation outside the Appium process. */
import {fork, type ChildProcess} from 'node:child_process';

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
  root?: XPathNode;
  filter?: {values: string[]; pattern: string};
  selector: string;
  scoped: boolean;
}

type Query = XPathRequest & ({root: XPathNode} | {filter: NonNullable<XPathRequest['filter']>});

interface Result {
  indices: number[];
  reusable: boolean;
}

type Reply = Result | {error: string};

function startEvaluator() {
  const env = {...process.env};
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'NODE_OPTIONS') {
      delete env[key];
    }
  }
  return fork(new URL('./xpath-process.js', import.meta.url), [], {
    execArgv: ['--max-old-space-size=256'],
    env,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
}

/** Serialize queries per session. The evaluator holds just the last DOM. */
export class XPathEvaluator {
  private child?: ChildProcess;
  private root?: XPathNode;
  private idle?: NodeJS.Timeout;
  private tail = Promise.resolve();
  private closed = false;
  private pending?: {resolve: (reply: Reply) => void; reject: (reason: Error) => void};

  run(request: Query, timeoutMs = 5000) {
    const result = this.tail.then(() => this.evaluate(request, timeoutMs));
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  close() {
    this.closed = true;
    this.stop('XPath evaluator closed');
  }

  private stop(reason: string) {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = undefined;
    this.root = undefined;
    this.pending?.reject(new errors.InvalidSelectorError(reason));
    this.pending = undefined;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }
  }

  private start() {
    const child = startEvaluator();
    const failed = () => {
      if (this.child === child) {
        this.stop('XPath evaluator stopped before returning a result');
      }
    };
    child.on('error', failed);
    child.once('exit', failed);
    child.once('disconnect', failed);
    child.on('message', (reply: Reply) => {
      if (this.child === child) {
        this.pending?.resolve(reply);
      }
    });
    return child;
  }

  private async evaluate({root, selector, scoped, filter}: Query, timeoutMs: number) {
    if (this.closed) {
      throw new errors.InvalidSelectorError('XPath evaluator closed');
    }
    clearTimeout(this.idle);
    const child = (this.child ??= this.start());
    const timer = setTimeout(() => this.stop('XPath evaluation timed out'), timeoutMs);
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        this.pending = {resolve, reject};
        child.send({root: this.root === root ? undefined : root, selector, scoped, filter, timeoutMs});
      });
      // Only omit the input after a successful exchange with this process.
      if (!filter) {
        this.root = 'error' in reply ? undefined : root;
      }
      if ('error' in reply) {
        throw new errors.InvalidSelectorError(reply.error);
      }
      return reply;
    } finally {
      clearTimeout(timer);
      this.pending = undefined;
      if (this.child === child) {
        child.unref();
        child.channel?.unref();
        this.idle = setTimeout(() => this.stop('XPath evaluator idle'), 30_000).unref();
      }
    }
  }
}
