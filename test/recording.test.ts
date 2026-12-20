import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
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
  assert.equal(await new ScreenRecorder().stop(), '');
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
    const stop = t.mock.method(ScreenRecorder.prototype, 'stop', async () => {
      throw Error('clip consumed');
    });
    await assert.rejects(driver.execute('mobile: startRecordingScreen', [options]), errors.InvalidArgumentError);
    assert.equal(stop.mock.callCount(), 0);
  });
}

test('a stopped window cannot consume the previous recording', async (t) => {
  const recorder = new ScreenRecorder();
  const stop = t.mock.method(recorder, 'stop', async () => {
    throw Error('clip consumed');
  });
  const source = {
    command: async () => Buffer.alloc(0),
    window: {pid: undefined, display: undefined},
  };
  await assert.rejects(recorder.start(source), errors.UnsupportedOperationError);
  assert.equal(stop.mock.callCount(), 0);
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
  const recorder = new ScreenRecorder(async (_, path) => {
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

test('forceRestart discards the failed encoder on the first attempt', async () => {
  let starts = 0;
  const recorder = new ScreenRecorder(async () => {
    if (starts++ === 0) {
      return async () => {
        throw new errors.UnknownError('encoder failed');
      };
    }
    return async () => {};
  });
  await recorder.start(headless);
  assert.equal(await recorder.start(headless, {forceRestart: true}), '');
  await recorder.stop({}, true);
  assert.equal(starts, 2);
});

test('a failed upload stops the replacement and preserves the first clip for retry', async () => {
  const stopped: string[] = [];
  let starts = 0;
  const recorder = new ScreenRecorder(async (_, path) => {
    const clip = String(++starts);
    await writeFile(path, clip);
    return async () => {
      stopped.push(clip);
    };
  });
  await recorder.start(headless);
  await recorder.finish();
  await assert.rejects(recorder.start(headless, {remotePath: 'invalid URL'}), {code: 'ERR_INVALID_URL'});
  assert.equal(await recorder.stop(), Buffer.from('1').toString('base64'));
  assert.deepEqual(stopped, ['1', '2']);
});
