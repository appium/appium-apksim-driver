/**
 * Implements the host side of the authenticated WebView bridge.
 * Send scripts to the Java helper and translate replies into WebDriver
 * values and errors. Page-side functions run inside the WebView and must
 * use only their arguments and browser globals. The driver switches contexts.
 *
 * @module webview
 */

import {createHmac, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, rmdir} from 'node:fs/promises';
import {createServer, type Socket} from 'node:net';
import {setTimeout as wait} from 'node:timers/promises';

import {errors} from 'appium/driver.js';

import {
  ELEMENT_KEY,
  MAX_ELEMENT_REFERENCES,
  MAX_RESPONSE_BYTES,
  WEBVIEW_PROTOCOL_VERSION,
  WEBVIEW_REPLY_GRACE_MS,
  WEBVIEW_SCRIPT_TIMEOUT_MS,
  WEBVIEW_HANDSHAKE_TIMEOUT_MS,
} from './constants.js';

type Pending = {resolve: (line: string) => void; reject: (error: Error) => void};
interface Peer {
  socket: Socket;
  pending?: Pending;
  busy?: boolean;
}

/** Authenticate the current app WebView and route one request at a time. */
export async function openBridge(warn: (message: string) => void) {
  // Keep the Unix socket path short and private on both supported hosts.
  const dir = await mkdtemp('/tmp/apksim-web-');
  const name = dir + '/bridge';
  const token = randomUUID();
  const clients = new Set<Socket>();
  // A second Activity can cover the first without detaching its WebView.
  // Keep authenticated peers in attachment order so Back restores the first.
  const peers: Peer[] = [];
  const activePeer = () => peers.findLast(({socket}) => !socket.destroyed);
  const server = createServer((socket) => {
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
    acceptPeer(socket, token, (peer, legacy) => {
      if (legacy) {
        warn(
          'Legacy WebView helper detected. Rebuild the test APK or runner APK to support script timeouts. The old helper can disconnect after 8 seconds.',
        );
      }
      peers.push(peer);
      socket.once('close', () => peers.splice(peers.indexOf(peer), 1));
    });
  });
  server.maxConnections = 16;
  async function cleanup() {
    try {
      await rmdir(dir);
    } catch (err) {
      warn('Cannot remove bridge directory: ' + String(err));
    }
  }
  try {
    server.listen(name);
    await once(server, 'listening');
  } catch (err) {
    await cleanup();
    throw err;
  }
  server.once('close', () => void cleanup());
  return {
    env: {APKSIM_WEB_SOCKET: name, APKSIM_WEB_TOKEN: token},
    get connected() {
      return !!activePeer();
    },
    close() {
      for (const socket of clients) {
        socket.destroy();
      }
      server.close();
    },
    async run(script: string | ((...args: never[]) => unknown), args: unknown[] = [], scriptTimeout?: number | null) {
      const current = activePeer();
      if (!current) {
        throw new errors.NoSuchContextError();
      }

      const body = typeof script === 'function' ? 'return (' + script.toString() + ')(...arguments)' : script;
      if (current.busy) {
        throw new errors.UnknownError('WebView command already in progress');
      }
      current.busy = true;
      try {
        return await runWebScript(body, args, scriptTimeout, (js, remaining, Timeout) => {
          if (current.socket.destroyed) {
            throw new errors.NoSuchContextError();
          }
          return request(current, js, remaining, Timeout);
        });
      } finally {
        current.busy = false;
      }
    },
  };
}

const evaluateSource = '(' + evaluate.toString().replaceAll('\n', ' ') + ')(...';

/** Poll the same WebView for a returned Promise without replaying the script. */
export async function runWebScript(
  body: string,
  args: unknown[],
  scriptTimeout: number | null | undefined,
  send: (js: string, remaining: number | null, Timeout: new () => Error) => Promise<string>,
) {
  // Keep repeated synchronous scripts byte-identical for the renderer's code cache.
  const params = JSON.stringify([body, args, ELEMENT_KEY, MAX_ELEMENT_REFERENCES]);
  const js = evaluateSource + params + ')';
  const Timeout = scriptTimeout === undefined ? errors.TimeoutError : errors.ScriptTimeoutError;
  const timeout = scriptTimeout === undefined ? WEBVIEW_SCRIPT_TIMEOUT_MS : scriptTimeout;
  const deadline = timeout === null ? null : performance.now() + timeout;
  let reply = parseReply(await send(js, timeout, Timeout), Timeout);
  if (!reply.pending) {
    return reply.value ?? null;
  }
  // Read an already resolved Promise immediately. Back off for slow scripts
  // so pending fetches do not keep posting work to the Android UI thread.
  const poll = 'document.__apksimRead?.(' + JSON.stringify(reply.pending) + ')';
  let delay = 4;
  const started = performance.now();
  while (reply.pending) {
    const remaining = deadline === null ? null : Math.ceil(deadline - performance.now());
    if (remaining !== null && remaining <= 0) {
      throw new Timeout();
    }
    reply = parseReply(await send(poll, remaining, Timeout), Timeout);
    if (reply.pending) {
      const budget = deadline === null ? Infinity : deadline - performance.now();
      if (budget <= 0) {
        throw new Timeout();
      }
      await wait(Math.min(delay, Math.ceil(budget / 2)));
      delay = Math.min(delay * 2, performance.now() - started < 250 ? 10 : 30);
    }
  }
  return reply.value ?? null;
}

function parseReply(line: string, Timeout: new () => Error) {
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
    throw new Timeout();
  }
  if (reply.stale) {
    throw new errors.StaleElementReferenceError();
  }
  if ('message' in reply) {
    throw new errors.JavaScriptError(String(reply.message));
  }
  return reply;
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
  function success(result: unknown) {
    const value = wrap(result);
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
  }
  function failure(err: unknown) {
    return {message: String(err), stale: err instanceof StaleElementReferenceError};
  }
  const page = document as Document & {__apksimRead?: (id: string) => unknown};
  delete page.__apksimRead;
  try {
    const value = Function(script).apply(window, args.map(unwrap));
    const then = value?.then;
    if (typeof then !== 'function') {
      return success(value);
    }
    const requestId = 'script-' + Math.random().toString(36).slice(2);
    let result: ReturnType<typeof success> | ReturnType<typeof failure> | undefined;
    page.__apksimRead = (id: string) => {
      if (id !== requestId) {
        return null;
      }
      if (!result) {
        return {pending: true};
      }
      delete page.__apksimRead;
      return result;
    };
    const read = page.__apksimRead;
    async function settle() {
      try {
        const resolved =
          value instanceof Promise && then === Promise.prototype.then
            ? await value
            : await new Promise((resolve, reject) => {
                then.call(value, resolve, reject);
              });
        if (page.__apksimRead === read) {
          result = success(resolved);
        }
      } catch (err) {
        result = failure(err);
      }
    }
    void settle();
    return {pending: requestId};
  } catch (err) {
    return failure(err);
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
  for (let attempt = 0; ; attempt++) {
    try {
      return await bridge.run(selectors[strategy], [selector, parent]);
    } catch (err) {
      // Back can detach the top WebView during a lookup. Only retry this
      // read on the surviving connection, never replay clicks or scripts.
      if (attempt === 0 && err instanceof errors.NoSuchContextError && bridge.connected) {
        continue;
      }
      if (err instanceof errors.JavaScriptError) {
        throw new errors.InvalidSelectorError(err.message);
      }
      throw err;
    }
  }
}

/** Self-contained element commands serialized into the page. */
export const webCommands = {
  getText: (e: HTMLElement) => e.innerText ?? e.textContent,
  getName: (e: HTMLElement) => e.localName,
  getAttribute: (e: Element, name: string) => {
    const value = e.getAttribute(name);
    if (value === null || !(e instanceof HTMLElement)) {
      return value;
    }
    const key = name.toLowerCase();
    const booleanAttributes: Record<string, string> = {
      allowfullscreen: 'iframe',
      async: 'script',
      autofocus: '*',
      autoplay: 'audio video',
      checked: 'input',
      controls: 'audio video',
      default: 'track',
      defer: 'script',
      disabled: 'button fieldset input optgroup option select textarea',
      formnovalidate: 'button input',
      inert: '*',
      ismap: 'img',
      itemscope: '*',
      loop: 'audio video',
      multiple: 'input select',
      muted: 'audio video',
      nomodule: 'script',
      novalidate: 'form',
      open: 'details dialog',
      playsinline: 'video',
      readonly: 'input textarea',
      required: 'input select textarea',
      reversed: 'ol',
      selected: 'option',
      shadowrootclonable: 'template',
      shadowrootdelegatesfocus: 'template',
      shadowrootserializable: 'template',
    };
    const tags = Object.hasOwn(booleanAttributes, key) ? booleanAttributes[key] : '';
    return tags === '*' || tags.split(' ').includes(e.localName) ? 'true' : value;
  },
  elementDisplayed: (e: HTMLElement) => e.checkVisibility({visibilityProperty: true, opacityProperty: true}),
  elementEnabled: (e: HTMLElement) => !e.matches(':disabled'),
  elementSelected: (e: HTMLElement & {selected?: boolean; checked?: boolean}) => Boolean(e.selected || e.checked),
  click: (e: HTMLElement) => {
    const select = e instanceof HTMLOptionElement ? e.closest('select') : null;
    if (!select || !(e instanceof HTMLOptionElement)) {
      e.scrollIntoView({block: 'center'});
      e.click();
      return;
    }
    select.scrollIntoView({block: 'center'});
    const mouse = (type: string) => select.dispatchEvent(new MouseEvent(type, {bubbles: true, cancelable: true}));
    mouse('mouseover');
    mouse('mousemove');
    mouse('mousedown');
    select.focus();
    if (!select.matches(':disabled') && !e.matches(':disabled')) {
      select.dispatchEvent(new Event('input', {bubbles: true}));
      const previous = e.selected;
      e.selected = select.multiple ? !previous : true;
      if (!previous) {
        select.dispatchEvent(new Event('change', {bubbles: true}));
      }
    }
    mouse('mouseup');
    mouse('click');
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

// Enforce the byte limit before decoding or buffering a whole line. Authentication
// has an absolute deadline even when the peer keeps sending partial data.
function acceptPeer(socket: Socket, token: string, authenticated: (peer: Peer, legacy: boolean) => void) {
  const handshake = token + ' ' + WEBVIEW_PROTOCOL_VERSION;
  const peer: Peer = {socket};
  const deadline = setTimeout(() => socket.destroy(), WEBVIEW_HANDSHAKE_TIMEOUT_MS);
  const chunks: Buffer[] = [];
  let size = 0;
  let ready = false;
  let challenged = false;
  socket.on('error', () => socket.destroy());
  socket.once('close', () => {
    clearTimeout(deadline);
    peer.pending?.reject(new errors.NoSuchContextError());
  });
  socket.on('data', (chunk: Buffer) => {
    size += chunk.length;
    const end = chunk.indexOf(10);
    const unexpected = ready ? !peer.pending : size > handshake.length + 1;
    if (unexpected || (end >= 0 && end !== chunk.length - 1)) {
      socket.destroy();
      return;
    }
    // Drain an oversized reply through its newline before allowing another
    // command. Closing this socket would end the instrumentation session.
    if (size > MAX_RESPONSE_BYTES) {
      chunks.length = 0;
      if (end >= 0) {
        peer.pending?.reject(new errors.UnknownError('WebView reply exceeds ' + MAX_RESPONSE_BYTES + ' bytes'));
        peer.pending = undefined;
        size = 0;
      }
      return;
    }
    chunks.push(chunk);
    if (end < 0) {
      return;
    }
    const line = Buffer.concat(chunks, size).toString('utf8', 0, size - 1);
    chunks.length = size = 0;
    if (!ready) {
      // New helpers verify the host before revealing their token. Older
      // helpers still send the token directly over the private socket.
      if (!challenged && /^3 [a-f0-9-]{36}$/.test(line)) {
        challenged = true;
        socket.write(createHmac('sha256', token).update(line).digest('base64') + '\n');
        return;
      }
      if (line !== handshake && line !== token) {
        socket.destroy();
        return;
      }
      clearTimeout(deadline);
      ready = true;
      authenticated(peer, line === token);
    } else {
      peer.pending?.resolve(line);
      peer.pending = undefined;
    }
  });
}

async function request(peer: Peer, script: string, timeout: number | null, Timeout: new () => Error) {
  if (peer.pending) {
    throw new errors.UnknownError('WebView command already in progress');
  }
  // Give the helper time to report a script timeout. A silent transport must
  // close because this protocol cannot correlate a late reply to its request.
  const timer =
    timeout === null
      ? undefined
      : setTimeout(
          () => {
            peer.pending?.reject(new Timeout());
            peer.socket.destroy();
          },
          Math.min(timeout + WEBVIEW_REPLY_GRACE_MS, 2 ** 31 - 1),
        );
  try {
    return await new Promise<string>((resolve, reject) => {
      peer.pending = {resolve, reject};
      peer.socket.write('/*' + (timeout ?? -1) + '*/' + script.replaceAll('\n', ' ') + '\n');
    });
  } finally {
    clearTimeout(timer);
    peer.pending = undefined;
  }
}
