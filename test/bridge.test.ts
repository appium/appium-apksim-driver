import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {connect} from 'node:net';
import {test, type TestContext} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {MAX_RESPONSE_BYTES, WEBVIEW_SCRIPT_TIMEOUT_MS} from '../lib/constants.js';
import {openBridge} from '../lib/webview.js';

const unix = {skip: process.platform === 'win32', timeout: 15000};

async function setup(t: TestContext) {
  const bridge = await openBridge();
  t.after(() => bridge.close());
  const {APKSIM_WEB_SOCKET: name, APKSIM_WEB_TOKEN: token} = bridge.env;
  const path = process.platform === 'darwin' ? name : '\0' + name;
  const attach = async () => {
    const socket = connect(path);
    socket.write(token + '\n');
    while (!bridge.connected) {
      await wait(10, undefined, {signal: t.signal});
    }
    return socket;
  };
  return {bridge, attach, path, token};
}

test('WebView authentication accepts a split token and rejects invalid peers', unix, async (t) => {
  const {bridge, path, token} = await setup(t);
  for (const invalid of ['invalid\n', 'x'.repeat(100)]) {
    const peer = connect(path);
    peer.write(invalid);
    await once(peer, 'close');
    assert.equal(bridge.connected, false);
  }
  const helper = connect(path);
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
  if (process.platform === 'darwin') {
    assert.equal(existsSync(path), false);
  }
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
  await assert.rejects(bridge.run('slow'), {name: 'ScriptTimeoutError'});
  helper.once('data', () => helper.write('{"value":"ok"}\n'));
  assert.equal(await bridge.run('return "ok"'), 'ok');
  const request = once(helper, 'data');
  const silent = assert.rejects(bridge.run('pending', [], 10), {name: 'ScriptTimeoutError'});
  const [packet] = await request;
  assert.ok(String(packet).startsWith('/*10*/'));
  await silent;
  assert.equal(bridge.connected, false);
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
