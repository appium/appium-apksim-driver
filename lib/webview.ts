/**
 * Implements the host side of the authenticated WebView bridge.
 * Send scripts to the Java helper and translate replies into WebDriver
 * values and errors. Page-side functions run inside the WebView and must
 * use only their arguments and browser globals. The driver switches contexts.
 *
 * @module webview
 */

import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer, type Socket} from 'node:net';

import {errors} from 'appium/driver.js';
import {system} from 'appium/support.js';

import {
  ELEMENT_KEY,
  MAX_ELEMENT_REFERENCES,
  MAX_RESPONSE_BYTES,
  WEBVIEW_REPLY_GRACE_MS,
  WEBVIEW_SCRIPT_TIMEOUT_MS,
  WEBVIEW_HANDSHAKE_TIMEOUT_MS,
} from './constants.js';

type Pending = {resolve: (line: string) => void; reject: (error: Error) => void};
interface Peer {
  socket: Socket;
  pending?: Pending;
}

// Enforce the byte limit before decoding or buffering a whole line. Authentication
// has an absolute deadline even when the peer keeps sending partial data.
function acceptPeer(socket: Socket, token: string, authenticated: (peer: Peer) => void) {
  const peer: Peer = {socket};
  const deadline = setTimeout(() => socket.destroy(), WEBVIEW_HANDSHAKE_TIMEOUT_MS);
  const chunks: Buffer[] = [];
  let size = 0;
  let ready = false;
  socket.on('error', () => socket.destroy());
  socket.once('close', () => {
    clearTimeout(deadline);
    peer.pending?.reject(new errors.NoSuchContextError());
  });
  socket.on('data', (chunk: Buffer) => {
    size += chunk.length;
    const end = chunk.indexOf(10);
    if (size > (ready ? MAX_RESPONSE_BYTES : token.length + 1) || (end >= 0 && end !== chunk.length - 1)) {
      socket.destroy();
      return;
    }
    chunks.push(chunk);
    if (end < 0) {
      return;
    }
    const line = Buffer.concat(chunks, size).toString('utf8', 0, size - 1);
    chunks.length = size = 0;
    if (!ready) {
      if (line !== token) {
        socket.destroy();
        return;
      }
      clearTimeout(deadline);
      ready = true;
      authenticated(peer);
    } else if (peer.pending) {
      peer.pending.resolve(line);
      peer.pending = undefined;
    } else {
      socket.destroy();
    }
  });
}

async function request(peer: Peer, script: string, timeout: number) {
  if (peer.pending) {
    throw new errors.UnknownError('WebView command already in progress');
  }
  // Give the helper time to report a script timeout. A silent transport must
  // close because this protocol cannot correlate a late reply to its request.
  const timer = setTimeout(
    () => {
      peer.pending?.reject(new errors.ScriptTimeoutError());
      peer.socket.destroy();
    },
    Math.min(timeout + WEBVIEW_REPLY_GRACE_MS, 2 ** 31 - 1),
  );
  try {
    return await new Promise<string>((resolve, reject) => {
      peer.pending = {resolve, reject};
      peer.socket.write('/*' + timeout + '*/' + script.replaceAll('\n', ' ') + '\n');
    });
  } finally {
    clearTimeout(timer);
    peer.pending = undefined;
  }
}

/** Authenticate the current app WebView and route one request at a time. */
export async function openBridge(scriptTimeout: () => number | null = () => null) {
  const name = (system.isMac() ? '/tmp/' : '') + 'apksim-' + randomUUID();
  const token = randomUUID();
  const clients = new Set<Socket>();
  let current: Peer | undefined;
  const server = createServer((socket) => {
    clients.add(socket);
    socket.once('close', () => {
      clients.delete(socket);
      if (current?.socket === socket) {
        current = undefined;
      }
    });
    acceptPeer(socket, token, (peer) => {
      // A recreated Activity may attach before the old WebView disconnects.
      current?.socket.destroy();
      current = peer;
    });
  });
  server.listen(name.startsWith('/') ? name : '\0' + name);
  await once(server, 'listening');
  return {
    env: {APKSIM_WEB_SOCKET: name, APKSIM_WEB_TOKEN: token},
    get connected() {
      return !!current && !current.socket.destroyed;
    },
    close() {
      for (const socket of clients) {
        socket.destroy();
      }
      server.close();
    },
    async run(script: string | ((...args: never[]) => unknown), args: unknown[] = []) {
      if (!current || current.socket.destroyed) {
        throw new errors.NoSuchContextError();
      }

      const body = typeof script === 'function' ? 'return (' + script.toString() + ')(...arguments)' : script;
      const params = JSON.stringify([body, args, ELEMENT_KEY, MAX_ELEMENT_REFERENCES]);
      const js = '(' + evaluate.toString() + ')(...' + params + ')';
      const line = await request(current, js, scriptTimeout() ?? WEBVIEW_SCRIPT_TIMEOUT_MS);
      let reply;
      try {
        reply = JSON.parse(line);
      } catch (err) {
        throw new errors.JavaScriptError('Malformed WebView reply', err as Error);
      }
      if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
        throw new errors.JavaScriptError('WebView evaluation failed');
      }
      if (reply.timeout) {
        throw new errors.ScriptTimeoutError();
      }
      if (reply.stale) {
        throw new errors.StaleElementReferenceError();
      }
      if ('message' in reply) {
        throw new errors.JavaScriptError(String(reply.message));
      }
      return reply.value ?? null;
    },
  };
}

// Serialized into the page by evaluateJavascript. Keep element IDs scoped to this document.
function evaluate(script: string, args: unknown[], key: typeof ELEMENT_KEY, maxReferences: number) {
  const {nodes, ids} = ((
    document as Document & {__apksimNodes?: {nodes: Map<string, Element>; ids: WeakMap<Element, string>}}
  ).__apksimNodes ??= {nodes: new Map(), ids: new WeakMap()});
  function mapChildren(value: unknown, convert: (entry: unknown) => unknown): unknown {
    if (Array.isArray(value)) {
      return value.map(convert);
    }
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, convert(v)]));
    }
    return value;
  }
  class StaleElementReferenceError extends Error {}
  function unwrap(arg: unknown): unknown {
    if (!arg || typeof arg !== 'object' || !(key in arg) || typeof arg[key] !== 'string') {
      return mapChildren(arg, unwrap);
    }
    const element = nodes.get(arg[key]);
    if (!element?.isConnected) {
      throw new StaleElementReferenceError();
    }
    return element;
  }
  const returned = new Set<string>();
  function wrap(value: unknown): unknown {
    if (value instanceof NodeList || value instanceof HTMLCollection) {
      return Array.from(value, wrap);
    }
    if (value instanceof Element) {
      if (!value.isConnected) {
        throw new StaleElementReferenceError();
      }
      const id = ids.get(value) ?? 'web-' + Math.random().toString(36).slice(2);
      nodes.set(id, value);
      ids.set(value, id);
      returned.add(id);
      return {[key]: id};
    }
    return mapChildren(value, wrap);
  }
  try {
    const value = wrap(Function(script).apply(window, args.map(unwrap)));
    if (returned.size && nodes.size > maxReferences) {
      for (const id of nodes.keys()) {
        if (nodes.size <= Math.max(maxReferences, returned.size)) {
          break;
        }
        if (!returned.has(id)) {
          nodes.delete(id);
        }
      }
    }
    return {value};
  } catch (err) {
    return {
      message: String(err),
      stale: err instanceof StaleElementReferenceError,
    };
  }
}

const selectors: Record<string, (query: string, parent?: Element) => Node[]> = {
  'css selector': (selector, parent) => [...(parent ?? document).querySelectorAll(selector)],
  id: (id, parent) => [...(parent ?? document).querySelectorAll('#' + CSS.escape(id))],
  'class name': (cls, parent) => [...(parent ?? document).getElementsByClassName(cls)],
  'tag name': (tag, parent) => [...(parent ?? document).getElementsByTagName(tag)],
  xpath: (query, parent) => {
    const result = document.evaluate(query, parent ?? document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE);
    const nodes = Array.from({length: result.snapshotLength}, (_, i) => result.snapshotItem(i)!);
    if (nodes.some((node) => !(node instanceof Element))) {
      throw new SyntaxError('Expected elements');
    }
    return nodes;
  },
};
export const webStrategies = Object.keys(selectors);

export async function findWeb(
  bridge: Awaited<ReturnType<typeof openBridge>>,
  strategy: string,
  selector: string,
  parent: Record<string, string> | null,
) {
  if (!Object.hasOwn(selectors, strategy)) {
    throw new errors.InvalidSelectorError(strategy);
  }
  try {
    return await bridge.run(selectors[strategy], [selector, parent]);
  } catch (err) {
    if (err instanceof errors.JavaScriptError) {
      throw new errors.InvalidSelectorError(err.message);
    }
    throw err;
  }
}

export const webCommands = {
  getText: (e: HTMLElement) => e.innerText ?? e.textContent,
  getName: (e: HTMLElement) => e.localName,
  getAttribute: (e: Element, name: string) => e.getAttribute(name),
  elementDisplayed: (e: HTMLElement) => e.checkVisibility({visibilityProperty: true, opacityProperty: true}),
  elementEnabled: (e: HTMLElement) => !e.matches(':disabled'),
  elementSelected: (e: HTMLElement & {selected?: boolean; checked?: boolean}) => Boolean(e.selected || e.checked),
  click: (e: HTMLElement) => {
    e.scrollIntoView({block: 'center'});
    e.click();
  },
  getElementRect: (e: HTMLElement) => {
    const {x, y, width, height} = e.getBoundingClientRect();
    return {x: x + scrollX, y: y + scrollY, width, height};
  },
  value: (e: HTMLInputElement | HTMLTextAreaElement, text: string | null) => {
    if (!e.matches('input:read-write, textarea:read-write')) {
      return false;
    }
    e.focus();
    // Bypass per-element value trackers so controlled inputs see a real change.
    const prototype = e instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')!.set!;
    setter.call(e, text === null ? '' : e.value + text);
    e.dispatchEvent(new Event('input', {bubbles: true}));
    e.dispatchEvent(new Event('change', {bubbles: true}));
    return true;
  },
};
