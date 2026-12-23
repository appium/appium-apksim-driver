/** Keep XPath parsing and evaluation outside the Appium process. */
import {fork, type ChildProcess} from 'node:child_process';

import {errors} from 'appium/driver.js';

/** XML-visible fields and the index into the parent's element list. */
export interface XPathNode {
  tag: string;
  keys?: string[];
  // JSON encodes holes as null. Numbers are reserved for boolean flags.
  attrs: (string | number | null)[];
  index?: number;
  children: XPathNode[];
}

/** A single document or subtree lookup. */
export interface XPathRequest {
  root?: XPathNode;
  selector: string;
  scoped: boolean;
}

interface Result {
  indices: number[];
  reusable: boolean;
}

type Reply = Result | {error: string};

/** Serialize queries per session. Keep one input per scope, matching the child's DOMs. */
export class XPathEvaluator {
  // Let session setup proceed without waiting for fork or module loading.
  prepare() {
    setImmediate(() => {
      if (!this.closed && !this.child) {
        try {
          this.child = this.start();
        } catch {
          // A failed warm-up must not prevent non-XPath commands. Retry on demand.
        }
      }
    });
  }

  async run(request: Required<XPathRequest>, timeoutMs = 5000) {
    const previous = this.tail;
    const done = Promise.withResolvers<void>();
    this.tail = done.promise;
    await previous;
    try {
      return await this.evaluate(request, timeoutMs);
    } finally {
      done.resolve();
    }
  }

  close() {
    this.closed = true;
    this.stop('XPath evaluator closed');
  }

  private child?: ChildProcess;
  private readonly roots = new Map<boolean, XPathNode>();
  private tail = Promise.resolve();
  private closed = false;
  private pending?: {resolve: (reply: Reply) => void; reject: (reason: Error) => void};

  private stop(reason: string) {
    const child = this.child;
    this.child = undefined;
    this.roots.clear();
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
    child.unref();
    child.channel?.unref();
    return child;
  }

  private async evaluate({root, selector, scoped}: Required<XPathRequest>, timeoutMs: number) {
    if (this.closed) {
      throw new errors.InvalidSelectorError('XPath evaluator closed');
    }
    const child = (this.child ??= this.start());
    const timer = setTimeout(() => this.stop('XPath evaluation timed out'), timeoutMs);
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        this.pending = {resolve, reject};
        child.send({root: this.roots.get(scoped) === root ? undefined : root, selector, scoped, timeoutMs});
      });
      // Only omit the input after a successful exchange with this process.
      if ('error' in reply) {
        this.roots.delete(scoped);
        throw new errors.InvalidSelectorError(reply.error);
      }
      this.roots.set(scoped, root);
      return reply;
    } finally {
      clearTimeout(timer);
      this.pending = undefined;
    }
  }
}

function startEvaluator() {
  // The evaluator never invokes a CLI or needs the app's environment.
  const {SystemRoot, LANG, LC_ALL, LC_CTYPE, TZ} = process.env;
  return fork(new URL('./xpath-process.js', import.meta.url), [], {
    execArgv: ['--max-old-space-size=256'],
    env: {SystemRoot, LANG, LC_ALL, LC_CTYPE, TZ},
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
}
