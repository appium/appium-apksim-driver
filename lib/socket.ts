/**
 * Serialize commands on one short-lived control socket per native session.
 * ApkSim frames binary responses with a byte count, independent of EOF.
 * The WebView bridge owns a separate connection and protocol.
 *
 * @module socket
 */

import {connect} from 'node:net';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {errors} from 'appium/driver.js';

import {MAX_RESPONSE_BYTES, SOCKET_IDLE_MS, SOCKET_MAX_AGE_MS, SOCKET_TIMEOUT_MS} from './constants.js';

/** Resolve a validated instance name to its local control socket. */
export function socketPath(instance: unknown) {
  if (typeof instance !== 'string' || !/^[a-zA-Z0-9_][\w.-]*$/.test(instance)) {
    throw new errors.InvalidArgumentError('Invalid instance name');
  }
  return join(homedir(), '.apksim', 'run', instance, 'control.sock');
}

/** Serialize framed commands and retire idle or expired connections. */
export class ControlSocket {
  constructor(
    private readonly path: string,
    private readonly idleMs = SOCKET_IDLE_MS,
    private readonly maxAgeMs = SOCKET_MAX_AGE_MS,
  ) {}

  /** One deadline covers the queue, socket I/O and any retry. */
  request(command: string, timeout = SOCKET_TIMEOUT_MS) {
    const deadline = performance.now() + timeout;
    const result = Promise.withResolvers<Buffer>();
    let state: 'queued' | 'active' | 'expired' = 'queued';
    const timer = setTimeout(() => {
      const error = new errors.TimeoutError('Socket deadline exceeded');
      if (state === 'active') {
        this.connection?.socket.destroy(error);
      }
      state = 'expired';
      result.reject(error);
    }, timeout);

    // Expiring the caller's promise must not let later commands bypass the queue.
    const previous = this.tail;
    const run = async () => {
      await previous;
      if (state === 'expired') {
        return;
      }
      state = 'active';
      try {
        result.resolve(await this.send(command, deadline));
      } catch (err) {
        result.reject(err);
      } finally {
        clearTimeout(timer);
      }
    };
    this.tail = run();
    return result.promise;
  }

  close() {
    this.closed = true;
    this.disconnect();
  }

  private connection?: Connection;
  private idle?: NodeJS.Timeout;
  private tail = Promise.resolve();
  private closed = false;
  private readonly disconnect = () => {
    clearTimeout(this.idle);
    this.connection?.socket.off('readable', this.disconnect);
    this.connection?.socket.destroy();
    this.connection = undefined;
  };

  private async send(command: string, deadline: number): Promise<Buffer> {
    if (this.closed) {
      throw new errors.UnknownError('Control socket is closed');
    }
    if (/[\r\n\0]/.test(command)) {
      throw new errors.InvalidArgumentError('Expected a single command');
    }
    // A promise continuation can run before an overdue timer callback.
    const start = performance.now();
    if (start >= deadline) {
      throw new errors.TimeoutError('Socket deadline exceeded');
    }
    clearTimeout(this.idle);
    // ApkSim serves only one client at a time. Yield to waiting CLI clients
    // even during continuous polling, without interrupting a slow response.
    if (this.connection) {
      const {socket, started} = this.connection;
      socket.off('readable', this.disconnect);
      if (socket.destroyed || start - started >= this.maxAgeMs) {
        this.disconnect();
      }
    }
    const reused = !!this.connection;
    const connection = (this.connection ??= open(this.path));
    try {
      connection.socket.write(command + '\n');
      const reply = await readFrame(connection);
      const now = performance.now();
      if (now >= deadline) {
        throw new errors.TimeoutError('Socket deadline exceeded');
      }
      const remaining = this.maxAgeMs - (now - connection.started);
      if (remaining <= 0 || !this.idleMs) {
        this.disconnect();
      } else {
        // A paused iterator only observes EOF on its next read. Discard
        // an idle peer on EOF or unsolicited data before the next write.
        connection.socket.once('readable', this.disconnect);
        this.idle = setTimeout(this.disconnect, Math.min(this.idleMs, remaining)).unref();
      }
      return reply;
    } catch (err) {
      this.disconnect();
      // A peer can disappear between the reuse check and write. Never replay
      // input or other side effects when delivery is uncertain.
      const code = (err as NodeJS.ErrnoException).code;
      const retryable = command === 'ping' || command === 'dump-views';
      if (reused && !this.closed && retryable && (code === 'ECONNRESET' || code === 'EPIPE')) {
        return this.send(command, deadline);
      }
      throw err;
    }
  }
}

/** Send a one-off command and release the socket immediately after launch probes or shutdown. */
export function request(path: string, command: string, timeout = SOCKET_TIMEOUT_MS) {
  return new ControlSocket(path, 0).request(command, timeout);
}

function open(path: string) {
  const socket = connect(path);
  return {socket, chunks: socket[Symbol.asyncIterator](), started: performance.now()};
}

type Connection = ReturnType<typeof open>;

function responseSize(header: string) {
  if (header.startsWith('ERR ')) {
    throw new errors.UnknownError(header.slice(4));
  }
  const length = Number(header.slice(3));
  if (!Number.isSafeInteger(length) || length < 0 || header !== 'OK ' + length) {
    throw new errors.UnknownError('Invalid response length: ' + header);
  }
  const size = header.length + 1 + length;
  if (size > MAX_RESPONSE_BYTES) {
    throw new errors.UnknownError('Oversized simulator response');
  }
  return size;
}

async function readFrame(connection: Connection): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  let expected: number | undefined;
  let offset = 0;
  while (true) {
    const {value, done} = await connection.chunks.next();
    if (done) {
      if (size) {
        throw new errors.UnknownError('Incomplete socket response');
      }
      throw Object.assign(new errors.UnknownError('Socket closed without a reply'), {code: 'ECONNRESET'});
    }
    const chunk: Buffer = value;
    size += chunk.length;
    if (size > MAX_RESPONSE_BYTES) {
      throw new errors.UnknownError('Oversized simulator response');
    }
    chunks.push(chunk);
    if (expected === undefined) {
      const end = chunk.indexOf(10);
      if (end < 0) {
        continue;
      }
      offset = size - chunk.length + end + 1;
      const header = chunks.length === 1 ? chunk : Buffer.concat(chunks, offset);
      expected = responseSize(header.toString('utf8', 0, offset - 1));
    }
    if (size > expected) {
      throw new errors.UnknownError('Unexpected bytes after socket response');
    }
    if (size === expected) {
      return (chunks.length === 1 ? chunk : Buffer.concat(chunks, size)).subarray(offset);
    }
  }
}
