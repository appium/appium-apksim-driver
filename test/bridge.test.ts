import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {connect} from 'node:net';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';

import {openBridge} from '../lib/webview.js';

test(
  'WebView socket authenticates the helper and closes with the session',
  {
    skip: process.platform === 'win32',
    timeout: 5000,
  },
  async (t) => {
    const bridge = await openBridge();
    const {APKSIM_WEB_SOCKET: name, APKSIM_WEB_TOKEN: token} = bridge.env;
    const path = process.platform === 'darwin' ? name : '\0' + name;
    try {
      const rejected = connect(path);
      rejected.write('invalid\n');
      await once(rejected, 'close');
      assert.equal(bridge.connected, false);

      const oversized = connect(path);
      oversized.write('x'.repeat(100));
      await once(oversized, 'close');
      assert.equal(bridge.connected, false);

      const helper = connect(path);
      // A token can span multiple socket reads.
      helper.write(token.slice(0, 8));
      await wait(10);
      assert.equal(bridge.connected, false);
      helper.write(token.slice(8) + '\n');
      while (!bridge.connected) {
        await wait(10, undefined, {signal: t.signal});
      }
      for (const reply of ['{', 'null', 'true', '[]']) {
        helper.once('data', () => helper.write(reply + '\n'));
        await assert.rejects(bridge.run('return 1'), {name: 'JavaScriptError'});
      }
      helper.once('data', () => helper.write('{"value":"ok"}\n'));
      assert.equal(await bridge.run('return "ok"'), 'ok');
      const request = once(helper, 'data');
      const silent = assert.rejects(bridge.run('pending', [], 10), {name: 'ScriptTimeoutError'});
      const [packet] = await request;
      assert.ok(String(packet).startsWith('/*10*/'));
      await silent;
      assert.equal(bridge.connected, false);

      const next = connect(path);
      next.write(token + '\n');
      while (!bridge.connected) {
        await wait(10, undefined, {signal: t.signal});
      }
      const old = assert.rejects(bridge.run('return 1'), {name: 'NoSuchContextError'});
      const replacement = connect(path);
      replacement.write(token + '\n');
      await old;
      replacement.once('data', () => replacement.write('{"timeout":true}\n'));
      await assert.rejects(bridge.run('slow'), {name: 'ScriptTimeoutError'});
      replacement.once('data', () => replacement.write('{"value":2}\n'));
      assert.equal(await bridge.run('return 2'), 2);
      const pending = assert.rejects(bridge.run('pending'), {name: 'NoSuchContextError'});
      bridge.close();
      await pending;
    } finally {
      bridge.close();
    }
    if (process.platform === 'darwin') {
      assert.equal(existsSync(name), false);
    }
  },
);
