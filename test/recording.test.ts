import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {dirname} from 'node:path';
import {test} from 'node:test';

import {errors} from 'appium/driver.js';

import {ApkSimDriver} from '../lib/driver.js';
import {recordingOptions, ScreenRecorder} from '../lib/recording.js';

for (const options of [
  {videoSize: '540:1200'},
  {videoSize: '541x1200'},
  {videoSize: '0x0'},
  {videoSize: '8192x8192'},
  {timeLimit: 'oops'},
  {timeLimit: 0},
  {timeLimit: 1801},
  {bitRate: -1},
  {bitRate: '1M'},
]) {
  test('rejects recording options ' + JSON.stringify(options), () => {
    assert.throws(() => recordingOptions(options), errors.InvalidArgumentError);
  });
}

test('accepts numeric strings from Android clients', () => {
  const {rate, seconds} = recordingOptions({videoSize: '540x1200', bitRate: '2000000', timeLimit: '30'});
  assert.equal(rate, 2000000);
  assert.equal(seconds, 30);
  assert.throws(() => recordingOptions({bugReport: true}), errors.UnsupportedOperationError);
});

test('stopping before start needs no encoder', async () => {
  assert.equal(await new ScreenRecorder(assert.fail).stop(), '');
});

test('mobile recording accepts flat options and stops even after switching to a WebView', async () => {
  class TestDriver extends ApkSimDriver {
    get capture() {
      return this.recorder;
    }
  }
  const driver = new TestDriver();
  driver.capture.start = async (_, options) => {
    assert.equal(options?.videoSize, '540x1200');
    assert.equal(options?.timeLimit, 30);
    assert.equal(options?.forceRestart, true);
    return '';
  };
  driver.capture.stop = async (options) => {
    assert.equal(options?.remotePath, 'https://example.org/clip');
    assert.equal(options?.method, 'POST');
    return '';
  };
  await driver.execute('mobile:startRecordingScreen', [{forceRestart: true, timeLimit: 30, videoSize: '540x1200'}]);
  driver.context = 'WEBVIEW_demo';
  await driver.execute('mobile: stopRecordingScreen', [{method: 'POST', remotePath: 'https://example.org/clip'}]);
});

for (const options of [{forceRestart: 'false'}, {bugReport: 'false'}, {timeLimit: true}, {bitRate: [500000]}]) {
  test('invalid options leave the previous clip intact: ' + JSON.stringify(options), async (t) => {
    const driver = new ApkSimDriver();
    const finish = t.mock.method(ScreenRecorder.prototype, 'finish', async () => {
      throw Error('clip consumed');
    });
    await assert.rejects(driver.execute('mobile: startRecordingScreen', [options]), errors.InvalidArgumentError);
    assert.equal(finish.mock.callCount(), 0);
  });
}

test('a stopped window cannot consume the previous recording', async (t) => {
  const recorder = new ScreenRecorder(assert.fail);
  const finish = t.mock.method(recorder, 'finish', async () => {
    throw Error('clip consumed');
  });
  const source = {
    command: async () => Buffer.alloc(0),
    window: {pid: undefined, display: undefined},
  };
  await assert.rejects(recorder.start(source), errors.UnsupportedOperationError);
  assert.equal(finish.mock.callCount(), 0);
});

test('a failed encoder does not block managed app termination or activation', async (t) => {
  const driver = new ApkSimDriver();
  let running = true;
  driver.queryAppState = async () => (running ? 4 : 1);
  driver.process = {
    path: '',
    pid: undefined,
    display: undefined,
    isInstalled: async () => true,
    stop: async () => {},
    terminate: async () => {
      running = false;
    },
    restart: async () => {
      running = true;
    },
  };
  t.mock.method(ScreenRecorder.prototype, 'finish', async () => {
    throw Error('encoder exited');
  });
  assert.equal(await driver.terminateApp('demo'), true);
  assert.equal(running, false);
  await driver.activateApp('demo');
  assert.equal(running, true);
});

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
