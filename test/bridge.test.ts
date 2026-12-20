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

      const helper = connect(path);
      helper.write(token + '\n');
      while (!bridge.connected) {
        await wait(10, undefined, {signal: t.signal});
      }
      for (const reply of ['{', 'null', 'true', '[]']) {
        helper.once('data', () => helper.write(reply + '\n'));
        await assert.rejects(bridge.run('return 1'), {name: 'JavaScriptError'});
      }
      helper.once('data', () => helper.write('{"value":"ok"}\n'));
      assert.equal(await bridge.run('return "ok"'), 'ok');
    } finally {
      bridge.close();
    }
    if (process.platform === 'darwin') {
      assert.equal(existsSync(name), false);
    }
  },
);
