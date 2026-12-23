import assert from 'node:assert/strict';
import {test} from 'node:test';

import {errors} from 'appium/driver.js';

import {ApkSimDriver} from '../../lib/driver.js';
import {recordingOptions, ScreenRecorder} from '../../lib/recording.js';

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
  driver.opts.automationName = 'ApkSim';
  driver.allowInsecure = ['apksim:apksim_recording_upload'];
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

for (const fail of [false, true]) {
  test('session deletion drains recording startup, failure=' + fail, async (t) => {
    const driver = new ApkSimDriver();
    const events: string[] = [];
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    t.mock.method(ScreenRecorder.prototype, 'start', async () => {
      started.resolve();
      await resume.promise;
      events.push('settled');
      if (fail) {
        throw new Error('encoder failed');
      }
      return '';
    });
    t.mock.method(ScreenRecorder.prototype, 'discard', async () => {
      events.push('discard');
    });
    const recording = driver.mobileStartRecordingScreen();
    await started.promise;
    const deletion = driver.deleteSession();
    await assert.rejects(driver.mobileStartRecordingScreen(), /closing/);
    resume.resolve();
    if (fail) {
      await assert.rejects(recording, /encoder failed/);
    } else {
      await recording;
    }
    await deletion;
    assert.deepEqual(events, ['settled', 'discard']);
  });
}

test('delete cancels queued starts and releases resources only once', async (t) => {
  const driver = new ApkSimDriver();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const start = t.mock.method(ScreenRecorder.prototype, 'start', async () => {
    entered.resolve();
    await release.promise;
    return '';
  });
  const discard = t.mock.method(ScreenRecorder.prototype, 'discard', async () => {});
  const first = driver.mobileStartRecordingScreen();
  await entered.promise;
  const queued = assert.rejects(driver.mobileStartRecordingScreen(), /closing/);
  const deletions = [driver.deleteSession(), driver.deleteSession()];
  release.resolve();
  await Promise.all([first, queued, ...deletions]);
  assert.equal(start.mock.callCount(), 1);
  assert.equal(discard.mock.callCount(), 1);
});

test('a failed recording change does not block a queued change', async (t) => {
  const driver = new ApkSimDriver();
  const events: string[] = [];
  t.mock.method(ScreenRecorder.prototype, 'start', async () => {
    events.push('start');
    await Promise.resolve();
    events.push('failed');
    throw new Error('unavailable');
  });
  t.mock.method(ScreenRecorder.prototype, 'stop', async () => {
    events.push('stop');
    return '';
  });
  await Promise.all([
    assert.rejects(driver.mobileStartRecordingScreen(), /unavailable/),
    driver.mobileStopRecordingScreen(),
  ]);
  assert.deepEqual(events, ['start', 'failed', 'stop']);
});

test('queued recordings validate the process after termination and activation', async (t) => {
  const driver = new ApkSimDriver();
  let pid: number | undefined = 42;
  driver.process = {
    path: '',
    display: undefined,
    get pid() {
      return pid;
    },
    isInstalled: async () => true,
    restart: async () => {
      pid = 43;
    },
    terminate: async () => {
      pid = undefined;
    },
    stop: async () => {},
  };
  driver.queryAppState = async () => (pid ? 4 : 1);
  const start = t.mock.method(ScreenRecorder.prototype, 'start', async () => 'started');
  await Promise.all([
    driver.terminateApp('demo'),
    assert.rejects(driver.mobileStartRecordingScreen(), /Activate the managed app/),
  ]);
  assert.equal(start.mock.callCount(), 0);
  const [, recording] = await Promise.all([driver.activateApp('demo'), driver.mobileStartRecordingScreen()]);
  assert.equal(recording, 'started');
  assert.equal(start.mock.callCount(), 1);
});

test('uploads require an explicit grant before start or stop can change recording state', async (t) => {
  const driver = new ApkSimDriver();
  driver.opts.automationName = 'ApkSim';
  driver.allowInsecure = ['apksim:apksim_launch'];
  const start = t.mock.method(ScreenRecorder.prototype, 'start', async () => '');
  const stop = t.mock.method(ScreenRecorder.prototype, 'stop', async () => '');
  for (const method of ['startRecordingScreen', 'stopRecordingScreen']) {
    await assert.rejects(
      driver.execute('mobile: ' + method, [{remotePath: 'https://example.org/clip'}]),
      /apksim_recording_upload/,
    );
  }
  assert.equal(start.mock.callCount(), 0);
  assert.equal(stop.mock.callCount(), 0);
});
