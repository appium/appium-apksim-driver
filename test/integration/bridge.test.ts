import assert from 'node:assert/strict';
import {createHmac, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {existsSync, statSync} from 'node:fs';
import {connect} from 'node:net';
import {dirname} from 'node:path';
import {createInterface} from 'node:readline';
import {PassThrough, type Readable} from 'node:stream';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {MAX_RESPONSE_BYTES, WEBVIEW_SCRIPT_TIMEOUT_MS, WEBVIEW_REPLY_GRACE_MS} from '../../lib/constants.js';
import {openBridge} from '../../lib/webview.js';

const unix = {skip: process.platform === 'win32', timeout: 15000};

async function readProof(input: Readable) {
  const lines = createInterface({input});
  try {
    const [proof] = await once(lines, 'line');
    return proof;
  } finally {
    lines.close();
    input.resume();
  }
}

test('the helper reads a host proof split across chunks', async () => {
  const input = new PassThrough();
  const proof = readProof(input);
  input.write('first');
  input.write('second');
  input.end('\n');
  assert.equal(await proof, 'firstsecond');
});

async function setup(t: TestContext) {
  const warnings: string[] = [];
  const bridge = await openBridge((message) => warnings.push(message));
  t.after(() => bridge.close());
  const {APKSIM_WEB_SOCKET: path, APKSIM_WEB_TOKEN: token} = bridge.env;
  const verifyHost = async () => {
    const socket = connect(path);
    const challenge = '3 ' + randomUUID();
    socket.write(challenge + '\n');
    assert.equal(await readProof(socket), createHmac('sha256', token).update(challenge).digest('base64'));
    return socket;
  };
  const attach = async () => {
    const socket = await verifyHost();
    socket.write(token + '\n');
    while (!bridge.connected) {
      await wait(10, undefined, {signal: t.signal});
    }
    return socket;
  };
  return {bridge, verifyHost, attach, path, token, warnings};
}

test('WebView authentication accepts a split token and rejects invalid peers', unix, async (t) => {
  const {bridge, path, token, verifyHost} = await setup(t);
  for (const invalid of [token + '\n', token + ' 2\n', 'invalid\n', 'x'.repeat(100)]) {
    const peer = connect(path);
    peer.write(invalid);
    await once(peer, 'close');
    assert.equal(bridge.connected, false);
  }
  const rejected = await verifyHost();
  rejected.write(randomUUID() + '\n');
  await once(rejected, 'close');
  assert.equal(bridge.connected, false);
  const helper = await verifyHost();
  helper.write(token.slice(0, 8));
  await wait(10);
  assert.equal(bridge.connected, false);
  helper.write(token.slice(8) + '\n');
  while (!bridge.connected) {
    await wait(10, undefined, {signal: t.signal});
  }
  const pending = assert.rejects(bridge.run('pending'), {name: 'NoSuchContextError'});
  bridge.close();
  await pending;
  assert.equal(existsSync(path), false);
});

test('a malformed or oversized reply fails only its own command', unix, async (t) => {
  const {bridge, attach} = await setup(t);
  const helper = await attach();
  for (const reply of ['{', 'null', 'true', '[]']) {
    helper.once('data', () => helper.write(reply + '\n'));
    await assert.rejects(bridge.run('return 1'), {name: 'JavaScriptError'});
  }
  helper.once('data', () => {
    helper.write(Buffer.alloc(MAX_RESPONSE_BYTES, 32));
    helper.write('{"value":1}\n');
  });
  await assert.rejects(bridge.run('big'), /WebView reply exceeds/);
  helper.once('data', () => helper.write('{"value":2}\n'));
  assert.equal(await bridge.run('return 2'), 2);
});

test('a reported timeout preserves the connection, a silent transport closes it', unix, async (t) => {
  const {bridge, attach} = await setup(t);
  const helper = await attach();
  helper.once('data', (data) => {
    assert.ok(String(data).startsWith('/*' + WEBVIEW_SCRIPT_TIMEOUT_MS + '*/'));
    helper.write('{"timeout":true}\n');
  });
  await assert.rejects(bridge.run('slow'), {name: 'TimeoutError'});
  helper.once('data', () => helper.write('{"timeout":true}\n'));
  await assert.rejects(bridge.run('slow', [], WEBVIEW_SCRIPT_TIMEOUT_MS), {name: 'ScriptTimeoutError'});
  helper.once('data', () => helper.write('{"value":"ok"}\n'));
  assert.equal(await bridge.run('return "ok"'), 'ok');
  const request = once(helper, 'data');
  const silent = assert.rejects(bridge.run('pending', [], 10), {name: 'ScriptTimeoutError'});
  const [packet] = await request;
  assert.ok(String(packet).startsWith('/*10*/'));
  await silent;
  assert.equal(bridge.connected, false);
});

test('a silent internal command reports a command timeout', unix, async (t) => {
  const {bridge, attach, warnings} = await setup(t);
  const helper = await attach();
  assert.deepEqual(warnings, []);
  t.mock.timers.enable({apis: ['setTimeout']});
  const pending = assert.rejects(bridge.run('return document.title'), {name: 'TimeoutError'});
  t.mock.timers.tick(WEBVIEW_SCRIPT_TIMEOUT_MS + WEBVIEW_REPLY_GRACE_MS);
  await pending;
  assert.equal(bridge.connected, false);
  helper.destroy();
});

test('an unlimited script still rejects when the WebView detaches', unix, async (t) => {
  const {bridge, attach} = await setup(t);
  const helper = await attach();
  const request = once(helper, 'data');
  const pending = assert.rejects(bridge.run('pending', [], null), {name: 'NoSuchContextError'});
  const [packet] = await request;
  assert.ok(String(packet).startsWith('/*-1*/'));
  helper.end();
  await pending;
  assert.equal(bridge.connected, false);
});

test('late authentication cannot displace a newer WebView, and Back restores the older one', unix, async (t) => {
  const {bridge, token, attach, verifyHost} = await setup(t);
  const older = await verifyHost();
  const newer = await attach();
  older.write(token + '\n');
  // Complete a round trip before checking which peer receives the next command.
  newer.once('data', () => newer.write('{"value":"newer"}\n'));
  older.once('data', () => older.write('{"value":"older"}\n'));
  assert.equal(await bridge.run('return document.title'), 'newer');
  newer.once('data', () => newer.write('{"value":"newer"}\n'));
  assert.equal(await bridge.run('return document.title'), 'newer');
  newer.end();
  await once(newer, 'close');
  assert.equal(await bridge.run('return document.title'), 'older');
});

test('the bridge proves its identity before the helper sends the token', unix, async (t) => {
  const {bridge, path, token, verifyHost} = await setup(t);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  const socket = await verifyHost();
  assert.equal(bridge.connected, false);
  socket.write(token + '\n');
  while (!bridge.connected) {
    await wait(10, undefined, {signal: t.signal});
  }
  bridge.close();
  while (existsSync(dirname(path))) {
    await wait(10, undefined, {signal: t.signal});
  }
});
