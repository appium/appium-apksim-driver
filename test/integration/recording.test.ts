import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdtemp, readFile, readdir, rm, truncate, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {test} from 'node:test';

import {errors} from 'appium/driver.js';

import {RECORDING_MAX_INLINE_BYTES} from '../../lib/constants.js';
import {macRecorderPath, ScreenRecorder} from '../../lib/recording.js';

const headless = {command: async () => Buffer.alloc(0)};
test('a failed replacement leaves the previous clip retrievable', async () => {
  let starts = 0;
  const recorder = new ScreenRecorder(assert.fail, async (_, path) => {
    if (starts++) {
      throw new errors.UnknownError('startup failed');
    }
    await writeFile(path, 'previous');
    return async () => {};
  });
  await recorder.start(headless);
  await assert.rejects(recorder.start(headless), /startup failed/);
  assert.equal(await recorder.stop(), Buffer.from('previous').toString('base64'));
  assert.equal(await recorder.stop(), '');
});

for (const action of ['stop', 'restart', 'finish', 'forceRestart', 'discard'] as const) {
  test('an encoder failure during ' + action + ' releases the failed recording and allows recovery', async () => {
    const warnings: string[] = [];
    let failedDir = '';
    const recorder = new ScreenRecorder(
      (message) => warnings.push(message),
      async (_, path) => {
        if (!failedDir) {
          failedDir = dirname(path);
          return async () => {
            throw new errors.UnknownError('encoder failed');
          };
        }
        await writeFile(path, 'recovered');
        return async () => {};
      },
    );
    await recorder.start(headless);
    if (action === 'forceRestart' || action === 'discard') {
      if (action === 'forceRestart') {
        assert.equal(await recorder.start(headless, {forceRestart: true}), '');
      } else {
        await recorder.discard();
      }
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /encoder failed/);
    } else {
      await assert.rejects(action === 'restart' ? recorder.start(headless) : recorder[action](), /encoder failed/);
      assert.deepEqual(warnings, []);
    }
    assert.equal(existsSync(failedDir), false);
    if (action !== 'forceRestart') {
      assert.equal(await recorder.start(headless), '');
    }
    assert.equal(await recorder.stop(), Buffer.from('recovered').toString('base64'));
    assert.equal(await recorder.stop(), '');
  });
}

test('a failed upload preserves the finalized clip without starting another encoder', async () => {
  let starts = 0;
  let stops = 0;
  const recorder = new ScreenRecorder(assert.fail, async (_, path) => {
    starts++;
    await writeFile(path, 'previous');
    return async () => {
      stops++;
    };
  });
  await recorder.start(headless);
  await recorder.finish();
  await assert.rejects(recorder.start(headless, {remotePath: 'invalid URL'}), {code: 'ERR_INVALID_URL'});
  assert.equal(await recorder.stop(), Buffer.from('previous').toString('base64'));
  assert.equal(starts, 1);
  assert.equal(stops, 1);
});

for (const failStartup of [false, true]) {
  test('upload completes once before replacement startup ' + (failStartup ? 'fails' : 'succeeds'), async (t) => {
    const events: string[] = [];
    const server = createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        events.push('upload');
        res.end();
      });
    });
    server.listen(0, '127.0.0.1');
    t.after(() => {
      server.close();
    });
    await once(server, 'listening');
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const recorder = new ScreenRecorder(assert.fail, async (_, path) => {
      events.push('start');
      if (failStartup && events.length > 1) {
        throw new errors.UnknownError('startup failed');
      }
      await writeFile(path, 'clip');
      return async () => {};
    });
    await recorder.start(headless);
    const remotePath = 'http://127.0.0.1:' + address.port + '/clip';
    const options = {remotePath, method: 'POST', timeLimit: 1} as const;
    if (failStartup) {
      await assert.rejects(recorder.start(headless, options), /startup failed/);
      assert.equal(await recorder.stop(options), '');
    } else {
      assert.equal(await recorder.start(headless, options), '');
    }
    await recorder.discard();
    assert.deepEqual(events, ['start', 'upload', 'start']);
  });
}

test('oversized clips remain available after stop and replacement refuse Base64', async (t) => {
  let file = '';
  const recorder = new ScreenRecorder(assert.fail, async (_, path) => {
    file = path;
    await writeFile(path, '');
    await truncate(path, RECORDING_MAX_INLINE_BYTES + 1);
    return async () => {};
  });
  t.after(() => recorder.discard());
  await recorder.start(headless);
  await assert.rejects(recorder.stop(), /64 MiB.*remotePath/);
  await assert.rejects(recorder.start(headless), /64 MiB.*remotePath/);
  assert.ok(existsSync(file));
  await writeFile(file, 'clip');
  assert.equal(await recorder.stop(), Buffer.from('clip').toString('base64'));
});

test(
  'macOS recorder shares compilation, retries failures and reuses the published binary',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'recorder-test-'));
    const {HOME, PATH} = process.env;
    t.after(async () => {
      for (const [key, value] of Object.entries({HOME, PATH})) {
        if (value === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = value;
        }
      }
      await rm(home, {recursive: true, force: true});
    });
    process.env.HOME = home;
    process.env.PATH = home + ':' + PATH;
    const cache = join(home, 'Library', 'Caches', 'appium-apksim-driver');
    await writeFile(
      join(home, 'xcrun'),
      `#!/bin/sh
set -eu
test "$1" = swiftc
test "$3" = -o
echo build >> "$HOME/log"
echo partial > "$4"
if [ ! -f "$HOME/retry" ]; then
  touch "$HOME/retry"
  exit 1
fi
echo complete > "$4"
chmod 700 "$4"
`,
      {mode: 0o755},
    );

    await assert.rejects(macRecorderPath(), /swiftc/);
    assert.deepEqual(await readdir(cache), []);
    const [first, second] = await Promise.all([macRecorderPath(), macRecorderPath()]);
    assert.equal(first, second);
    assert.equal(await readFile(first, 'utf8'), 'complete\n');
    assert.equal(await macRecorderPath(), first);
    assert.equal(await readFile(join(home, 'log'), 'utf8'), 'build\nbuild\n');
    await rm(first);
    assert.equal(await macRecorderPath(), first);
    assert.equal(await readFile(join(home, 'log'), 'utf8'), 'build\nbuild\nbuild\n');
  },
);
