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
import {createInterface} from 'node:readline';

import {errors} from 'appium/driver.js';
import {system} from 'appium/support.js';

import {ELEMENT_KEY, MAX_ELEMENT_REFERENCES, SOCKET_TIMEOUT_MS, WEBVIEW_HANDSHAKE_TIMEOUT_MS} from './constants.js';

// Only the managed test process receives the credential. Never expose a TCP port.
export async function openBridge() {
  // Darwin lacks Linux's abstract socket namespace. Keep the path below sun_path's limit.
  const name = (system.isMac() ? '/tmp/' : '') + 'apksim-' + randomUUID();
  const token = randomUUID();
  const clients = new Set<Socket>();
  let current: {socket: Socket; lines: ReturnType<typeof createInterface>} | undefined;
  const server = createServer((socket) => {
    clients.add(socket);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      clients.delete(socket);
      if (current?.socket === socket) {
        current = undefined;
      }
    });
    socket.setTimeout(WEBVIEW_HANDSHAKE_TIMEOUT_MS, () => socket.destroy());
    const lines = createInterface({input: socket});
    lines.on('error', () => socket.destroy());
    lines.once('line', (line) => {
      if (line !== token || current) {
        return socket.destroy();
      }
      socket.setTimeout(0);
      current = {socket, lines};
    });
  });
  server.listen(name.startsWith('/') ? name : '\0' + name);
  await once(server, 'listening');
  return {
    env: {APKSIM_WEB_SOCKET: name, APKSIM_WEB_TOKEN: token},
    get connected() {
      return !!current;
    },
    close() {
      for (const socket of clients) {
        socket.destroy();
      }
      server.close();
    },
    async run(script: string | ((...args: never[]) => unknown), args: unknown[] = []) {
      if (!current) {
        throw new errors.NoSuchContextError();
      }
      const {socket, lines} = current;
      const body = typeof script === 'function' ? 'return (' + script.toString() + ')(...arguments)' : script;
      const params = JSON.stringify([body, args, ELEMENT_KEY, MAX_ELEMENT_REFERENCES]);
      const js = '(' + evaluate.toString() + ')(...' + params + ')';
      const result = new Promise<string>((resolve, reject) => {
        const closed = () => reject(new errors.NoSuchContextError());
        lines.once('close', closed);
        lines.once('line', (line) => {
          lines.off('close', closed);
          resolve(line);
        });
      });
      socket.setTimeout(SOCKET_TIMEOUT_MS);
      socket.write(js.replaceAll('\n', ' ') + '\n');
      const line = await result;
      socket.setTimeout(0);
      let reply;
      try {
        reply = JSON.parse(line);
      } catch (err) {
        throw new errors.JavaScriptError('Malformed WebView reply', err as Error);
      }
      if (!reply || typeof reply !== 'object' || Array.isArray(reply)) {
        throw new errors.JavaScriptError('WebView evaluation failed');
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
/** Locator names exposed while the WebView context is active. */
export const webStrategies = Object.keys(selectors);

/** Evaluate a DOM selector and translate selector errors for WebDriver. */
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

/** Self-contained element commands serialized into the page. */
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
    e.value = text === null ? '' : e.value + text;
    e.dispatchEvent(new Event('input', {bubbles: true}));
    e.dispatchEvent(new Event('change', {bubbles: true}));
    return true;
  },
};
