import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {ApkSim, ApkSimEnvironmentError} from '@appium/apksim';
import {errors} from 'appium/driver.js';

import {launch, launchFailure} from '../../lib/launch.js';

test('managed launches use the simulator CLI default timeout', async (t) => {
  const stop = new Error('stop before running the CLI');
  const create = t.mock.method(ApkSim, 'create', async () => {
    throw stop;
  });
  await assert.rejects(launch({apksimInstance: 'demo', appPackage: 'demo'}), stop);
  assert.equal(create.mock.calls[0].arguments[0]?.execTimeout, undefined);
});

test('reports unsupported hosts through @appium/apksim', async (t) => {
  // Exercise the real host check on Windows. Simulate an unsupported host elsewhere.
  if (process.platform !== 'win32') {
    t.mock.method(ApkSim, 'isSupportedPlatform', () => false);
  }
  await assert.rejects(launch({apksimInstance: 'demo', appPackage: 'demo'}), ApkSimEnvironmentError);
});

test('distinguishes launch timeout from CLI exit and retains the final diagnostic', async () => {
  const launcher = {pid: 123, isRunning: true};
  let diagnostic = '';
  const exited = Promise.resolve({code: 23, signal: null}).then((result) => {
    diagnostic = 'last line';
    return result;
  });
  const run = {process: launcher, exited, async stop() {}};
  const timeout = launchFailure(run, 'run', () => diagnostic);
  launcher.isRunning = false;
  const failure = launchFailure(run, 'instrument', () => diagnostic);
  assert.equal((await timeout).name, 'TimeoutError');
  assert.match((await failure).message, /exit code 23.*last line/);
});

for (const runner of [false, true]) {
  test(
    runner
      ? 'passes WebView credentials only through the runner environment'
      : 'a descendant holding stderr cannot block launcher cleanup',
    {
      skip: !ApkSim.isSupportedPlatform(),
      timeout: 5000,
    },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'launcher-'));
      process.env.APKSIM_TEST_PRIVATE = 'server-only';
      t.after(() => {
        delete process.env.APKSIM_TEST_PRIVATE;
      });
      const original = process.env.ANDROID_CLI;
      t.after(async () => {
        if (original === undefined) {
          delete process.env.ANDROID_CLI;
        } else {
          process.env.ANDROID_CLI = original;
        }
        await rm(dir, {recursive: true, force: true});
      });

      // The helper holds the pipe outside the launcher's process group.
      const cli = join(dir, 'android');
      await writeFile(
        cli,
        `#!/usr/bin/env node
if (process.argv.includes('silent')) process.exit(23);
if (process.argv.includes('help')) {
  console.log('am instrument');
  process.exit(0);
}
if (process.env.APKSIM_TEST_PRIVATE || !process.env.PATH) process.exit(2);
const {spawn} = require('node:child_process');
if (process.argv.includes('instrument')) {
  const token = process.env.APKSIM_WEB_TOKEN;
  if (token === 'test-token' && !process.argv.join(' ').includes(token)) console.error('private token');
  process.exit(1);
}
const helper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 6000)'], {
  detached: true, stdio: ['ignore', 'ignore', 'inherit'],
});
helper.unref();
console.error('launcher exited');
`,
        {mode: 0o755},
      );
      process.env.ANDROID_CLI = cli;
      const opts = {apksimInstance: 'demo', appPackage: 'demo', apksimWebViewRunner: runner};
      if (runner) {
        await assert.rejects(
          launch(opts, {APKSIM_WEB_TOKEN: 'test-token'}, () => false),
          /private token/,
        );
      } else {
        await assert.rejects(launch(opts), /launcher exited/);
        await assert.rejects(launch({...opts, appPackage: 'silent'}), {
          name: 'ApkSimCommandError',
          command: 'run',
          exitCode: 23,
        });
      }
    },
  );
}

for (const running of [true, false]) {
  test('preserves the launch ' + (running ? 'timeout' : 'exit code') + ' when cleanup fails', async (t) => {
    const cleanup = new ApkSimEnvironmentError('cannot stop runner');
    const timeout = new errors.TimeoutError('Launch timed out');
    t.mock.method(ApkSim, 'create', async () => ({
      startInstrumentation: async () => ({
        process: {isRunning: running},
        exited: Promise.resolve({code: 23, signal: null}),
        stop: async () => {
          throw cleanup;
        },
      }),
    }));
    await assert.rejects(
      launch({apksimInstance: 'failed-runner', appPackage: 'demo', apksimWebViewRunner: true}, {}, () => {
        throw timeout;
      }),
      running
        ? {name: 'TimeoutError', cause: cleanup}
        : {
            name: 'ApkSimCommandError',
            exitCode: 23,
            message: /exit code 23/,
            cause: cleanup,
          },
    );
  });
}

for (const runner of [false, true]) {
  test('filters the managed environment, instrumentation=' + runner, async (t) => {
    const check = async ({env}: {env: Record<string, string>}) => {
      assert.equal(env.APKSIM_TEST_PRIVATE, '');
      assert.equal(env.ANDROID_TEST_PRIVATE, '');
      assert.equal(env.APKSIM_WEB_TOKEN, 'explicit');
      assert.equal(env.PATH ?? env.Path, process.env.PATH);
      throw new Error('environment checked');
    };
    t.mock.method(ApkSim, 'create', async () => ({startApp: check, startInstrumentation: check}));
    process.env.APKSIM_TEST_PRIVATE = 'server-only';
    process.env.ANDROID_TEST_PRIVATE = 'server-only';
    try {
      await assert.rejects(
        launch(
          {apksimInstance: 'env-check', appPackage: 'demo', apksimWebViewRunner: runner},
          {APKSIM_WEB_TOKEN: 'explicit'},
          runner ? () => true : undefined,
        ),
        /environment checked/,
      );
      assert.equal(process.env.APKSIM_TEST_PRIVATE, 'server-only');
    } finally {
      delete process.env.APKSIM_TEST_PRIVATE;
      delete process.env.ANDROID_TEST_PRIVATE;
    }
  });
}
