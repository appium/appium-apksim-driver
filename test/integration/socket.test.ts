import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createServer, type Socket} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {MAX_RESPONSE_BYTES} from '../../lib/constants.js';
import {ControlSocket} from '../../lib/socket.js';

async function fixture(t: TestContext, idleMs = 5000, maxAgeMs = 10000) {
  const id = randomUUID();
  const path = process.platform === 'win32' ? '\\\\.\\pipe\\' + id : join(tmpdir(), id);
  const peers: Socket[] = [];
  const commands: string[] = [];
  const server = createServer((peer) => {
    peers.push(peer);
    let buffer = '';
    peer.on('data', (data) => {
      buffer += data;
      const lines = buffer.split('\n');
      buffer = lines.pop()!;
      for (const line of lines) {
        commands.push(line);
        if (line === 'binary') {
          peer.write('OK ');
          setImmediate(() => peer.write(Buffer.from([51, 10, 10, 0, 255])));
        } else if (line === 'drop' || (line === 'dump-views' && peers.length === 1)) {
          peer.end();
        } else if (line === 'invalid') {
          peer.write('OK 1\nabc');
        } else if (line === 'truncated') {
          peer.end('OK 10\nabc');
        } else if (line === 'missing') {
          peer.end('OK 3');
        } else if (line === 'large') {
          peer.write('OK ' + MAX_RESPONSE_BYTES + '\n');
        } else if (line === 'error') {
          peer.write('ERR unavailable\n');
        } else if (line === 'empty') {
          peer.write('OK 0\n');
        } else if (line !== 'silent') {
          peer.write('OK 5\npong\n');
        }
      }
    });
  });
  server.listen(path);
  await once(server, 'listening');
  const client = new ControlSocket(path, idleMs, maxAgeMs);
  t.after(() => {
    client.close();
    for (const peer of peers) {
      peer.destroy();
    }
    server.close();
  });
  return {client, peers, commands};
}

test('serializes overlapping commands and reads fragmented binary frames without EOF', async (t) => {
  const {client, peers, commands} = await fixture(t);
  const lines = ['ping', 'binary', 'empty', 'ping'];
  const replies = await Promise.all(lines.map((line) => client.request(line)));
  assert.deepEqual(commands, lines);
  assert.equal(peers.length, 1);
  assert.deepEqual(replies, [Buffer.from('pong\n'), Buffer.from([10, 0, 255]), Buffer.alloc(0), replies[0]]);
});

for (const line of ['invalid', 'truncated', 'missing', 'large', 'error']) {
  test('discards the connection after ' + line + ' reply', async (t) => {
    const {client, peers} = await fixture(t);
    await assert.rejects(client.request(line), {name: 'UnknownError'});
    assert.equal(String(await client.request('ping')), 'pong\n');
    assert.equal(peers.length, 2);
  });
}

test('disconnects when idle and reconnects on demand', async (t) => {
  const {client, peers} = await fixture(t, 20);
  await client.request('ping');
  await once(peers[0], 'close', {signal: AbortSignal.timeout(2000)});
  await client.request('ping');
  assert.equal(peers.length, 2);
});

test('yields a busy socket before the idle timeout', async (t) => {
  const {client, peers} = await fixture(t, 5000, 50);
  await client.request('ping');
  await wait(80);
  await client.request('ping');
  assert.equal(peers.length, 2);
});

test('retries a dropped read once on a fresh connection', async (t) => {
  const {client, commands} = await fixture(t);
  await client.request('ping');
  assert.equal(String(await client.request('dump-views')), 'pong\n');
  assert.deepEqual(commands, ['ping', 'dump-views', 'dump-views']);
});

test('never repeats a command of uncertain effect', async (t) => {
  const {client, commands} = await fixture(t);
  await client.request('ping');
  await assert.rejects(client.request('drop'));
  await client.request('ping');
  assert.deepEqual(commands, ['ping', 'drop', 'ping']);
});

test('queued input expires without interrupting the active request', {timeout: 5000}, async (t) => {
  const {client, peers, commands} = await fixture(t);
  t.mock.timers.enable({apis: ['setTimeout']});
  await client.request('ping');
  const received = once(peers[0], 'data');
  const first = client.request('silent');
  await received;
  const expired = assert.rejects(client.request('input tap 1 2', 1000), {name: 'TimeoutError'});
  const last = client.request('empty');
  t.mock.timers.tick(1000);
  await expired;
  assert.deepEqual(commands, ['ping', 'silent']);
  peers[0].write('OK 0\n');
  await Promise.all([first, last]);
  assert.deepEqual(commands, ['ping', 'silent', 'empty']);
  assert.equal(peers.length, 1);
});

test('socket I/O shares the queue deadline', {timeout: 5000}, async (t) => {
  const {client, peers} = await fixture(t);
  t.mock.timers.enable({apis: ['setTimeout']});
  await client.request('ping');
  const received = once(peers[0], 'data');
  const first = client.request('silent');
  await received;
  const second = assert.rejects(client.request('silent', 1000), {name: 'TimeoutError'});
  t.mock.timers.tick(600);
  const sent = once(peers[0], 'data');
  peers[0].write('OK 0\n');
  await first;
  await sent;
  t.mock.timers.tick(400);
  await second;
  assert.equal(String(await client.request('ping')), 'pong\n');
});

test('timeout releases the socket, and closing cancels pending and queued commands', async (t) => {
  const {client, commands} = await fixture(t);
  await assert.rejects(client.request('silent', 50), {name: 'TimeoutError'});
  await client.request('ping');
  const pending = assert.rejects(client.request('silent'));
  const queued = assert.rejects(client.request('binary'));
  await wait(10);
  client.close();
  await Promise.all([pending, queued]);
  assert(!commands.includes('binary'));
});

test('reopens after the server closes an idle connection before an input command', async (t) => {
  const {client, peers, commands} = await fixture(t);
  await client.request('ping');
  // Windows named pipes do not support a half-close.
  if (process.platform === 'win32') {
    peers[0].destroy();
  } else {
    peers[0].end();
  }
  await wait(40);
  await client.request('input tap 1 2');
  assert.deepEqual(commands, ['ping', 'input tap 1 2']);
  assert.equal(peers.length, 2);
});
