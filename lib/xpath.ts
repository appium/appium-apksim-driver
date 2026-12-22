/** Keep XPath parsing and evaluation outside the Appium process. */
import {fork, type ChildProcess} from 'node:child_process';

import {errors} from 'appium/driver.js';

import {planXPath} from './xpath-predicate.js';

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
  changes?: [position: number, key: string, value: string][];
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

// Position is the document-order offset, including the synthetic root.
// Any structural or attribute order change requires a complete new document.
function updates(before: XPathNode, after: XPathNode) {
  const changes: NonNullable<XPathRequest['changes']> = [];
  let position = 0;
  function visit(a: XPathNode, b: XPathNode): boolean {
    if (a.tag !== b.tag || a.index !== b.index || a.children.length !== b.children.length) {
      return false;
    }
    const pos = position++;
    const attrs = a.attrs;
    const incoming = b.attrs;
    const keys = Object.keys(attrs);
    const next = Object.keys(incoming);
    if (keys.length !== next.length) {
      return false;
    }
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key !== next[i]) {
        return false;
      }
      if (attrs[key] !== incoming[key]) {
        changes.push([pos, key, incoming[key]]);
      }
    }
    for (let i = 0; i < a.children.length; i++) {
      if (!visit(a.children[i], b.children[i])) {
        return false;
      }
    }
    return true;
  }
  return visit(before, after) ? changes : undefined;
}

function startEvaluator(loadDOM: boolean) {
  const env = {...process.env};
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'NODE_OPTIONS') {
      delete env[key];
    }
  }
  return fork(new URL('./xpath-runtime.cjs', import.meta.url), loadDOM ? ['dom'] : [], {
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

  // Overlap cold startup with dump-views. Never send a selector or snapshot
  // until the lookup has a valid context and owns the session queue.
  prepare(selector: string, scoped: boolean) {
    if (this.closed || this.child) {
      return;
    }
    const {indexed, predicate} = planXPath(selector, scoped);
    if (indexed || predicate?.conditions) {
      return;
    }
    try {
      this.child = this.start(!predicate);
    } catch {
      // A failed speculative start must not mask a dump or stale element error.
      // The actual lookup retries startup and reports any failure.
      return;
    }
    this.park(this.child);
  }

  private park(child: ChildProcess) {
    child.unref();
    child.channel?.unref();
    this.idle = setTimeout(() => this.stop('XPath evaluator idle'), 30_000).unref();
  }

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

  private start(loadDOM: boolean) {
    const child = startEvaluator(loadDOM);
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
    const child = (this.child ??= this.start(!filter));
    const timer = setTimeout(() => this.stop('XPath evaluation timed out'), timeoutMs);
    try {
      const reply = await new Promise<Reply>((resolve, reject) => {
        this.pending = {resolve, reject};
        const changes = root && this.root && root !== this.root ? updates(this.root, root) : undefined;
        child.send({
          changes,
          root: changes || this.root === root ? undefined : root,
          selector,
          scoped,
          filter,
          timeoutMs,
        });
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
        this.park(child);
      }
    }
  }
}
