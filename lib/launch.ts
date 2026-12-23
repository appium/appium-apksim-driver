/**
 * Owns managed ApkSim processes and temporary instances.
 * Use `@appium/apksim` to install packages, start apps or instrumentation,
 * and stop the process group. Wait for a native root view or a connected
 * WebView runner. The driver handles activity waits and attach-only sessions.
 *
 * @module launch
 */

import {mkdtemp} from 'node:fs/promises';
import {basename, dirname, isAbsolute, join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

import {
  ApkSim,
  ApkSimArgumentError,
  ApkSimCommandError,
  ApkSimEnvironmentError,
  ApkSimOutputError,
  type ApkSimRun,
  type StartAppOptions,
} from '@appium/apksim';
import {errors} from 'appium/driver.js';
import {fs} from 'appium/support.js';

import {
  DEVICE_PROFILES,
  LAUNCH_COMMAND_TIMEOUT_MS,
  LAUNCH_TIMEOUT_MS,
  SENSOR_POSES,
  WEBVIEW_RUNNER,
} from './constants.js';
import {startDisplay} from './display.js';
import {poll, windowProbe} from './poll.js';
import {request, socketPath} from './socket.js';

/** Validated session inputs used to launch a managed app or runner. */
export interface LaunchOptions {
  apksimInstance: string;
  app?: string;
  appPackage?: string;
  appActivity?: string;
  fullReset?: boolean;
  autoLaunch?: boolean;
  apksimProfile?: string;
  apksimWindow?: boolean;
  apksimNightMode?: boolean;
  apksimSensorPose?: string;
  apksimWebView?: boolean;
  apksimWebViewRunner?: boolean;
  noReset?: boolean;
}

/**
 * Translate launch capabilities into Android CLI app options.
 * @internal
 */
export function appOptions(opts: LaunchOptions): StartAppOptions {
  const {app, appPackage, appActivity, apksimProfile, apksimSensorPose} = opts;
  if (opts.autoLaunch === false && !appPackage) {
    throw new ApkSimArgumentError('autoLaunch=false requires appPackage');
  }
  if (opts.fullReset && !app) {
    throw new ApkSimArgumentError('fullReset requires a standalone APK');
  }
  if (apksimSensorPose != null && !SENSOR_POSES.includes(apksimSensorPose)) {
    throw new ApkSimArgumentError('Unknown sensor pose');
  }
  if (apksimProfile != null && !DEVICE_PROFILES.includes(apksimProfile)) {
    throw new ApkSimArgumentError('Unsupported apksim profile');
  }
  if (appPackage && !/^\w+(?:\.\w+)*$/.test(appPackage)) {
    throw new ApkSimArgumentError('Invalid appPackage');
  }
  if (appActivity != null && !/^\.?[\w$]+(?:\.[\w$]+)*$/.test(appActivity)) {
    throw new ApkSimArgumentError('Invalid appActivity');
  }
  if (app && (!isAbsolute(app) || !app.endsWith('.apk'))) {
    throw new ApkSimArgumentError('Expected an absolute local .apk path');
  }
  // Match the emulator's insets at layout time. Never accept a client-supplied file path.
  const profile =
    apksimProfile === 'phone-bars'
      ? fileURLToPath(new URL('../../android/profiles/phone-bars.json', import.meta.url))
      : apksimProfile;
  if (app) {
    return {app, appActivity, profile};
  }
  if (appPackage) {
    return {appPackage, appActivity, profile};
  }
  throw new ApkSimArgumentError('Expected app or appPackage');
}

// Only a managed native launch can apply these options.
/** Detect settings that require a managed native launch. */
export function hasNativeLaunchOptions(opts: Partial<LaunchOptions>) {
  return Boolean(
    opts.appActivity ||
    opts.autoLaunch === false ||
    opts.fullReset ||
    opts.apksimProfile ||
    opts.apksimWindow ||
    opts.apksimNightMode != null ||
    opts.apksimSensorPose ||
    opts.apksimWebView,
  );
}

/** Reserve the instance and return a handle that owns the app and its resources. */
export async function launch(opts: LaunchOptions, env?: Record<string, string>, runnerReady?: () => boolean) {
  const instance = opts.apksimInstance;
  let target = appOptions(opts);
  if (opts.apksimWebViewRunner) {
    const usesInstalledPackage = opts.appPackage && !opts.app && opts.noReset !== false;
    if (!runnerReady || !usesInstalledPackage || hasNativeLaunchOptions(opts)) {
      throw new ApkSimArgumentError('WebView runner requires an installed appPackage and no other launch options');
    }
  }
  const path = socketPath(instance);
  if (reservedInstances.has(instance)) {
    throw new ApkSimEnvironmentError('Instance already in use');
  }
  reservedInstances.add(instance);
  let cleanDir: string | undefined;
  let display: Awaited<ReturnType<typeof startDisplay>> | undefined;
  const release = async () => {
    reservedInstances.delete(instance);
    try {
      await display?.stop();
    } finally {
      if (cleanDir) {
        await fs.rimraf(cleanDir);
      }
    }
  };
  try {
    // --fresh also wipes unrelated packages. Isolate clean sessions instead.
    if (opts.noReset === false || opts.fullReset) {
      if (!target.app) {
        target = {app: await installedApk(opts), appActivity: target.appActivity, profile: target.profile};
      }
      const root = dirname(dirname(path));
      await fs.mkdirp(root);
      cleanDir = await mkdtemp(join(root, 'clean-'));
    }
    if (opts.apksimWindow && process.platform === 'linux') {
      display = await startDisplay();
      env = {...env, ...display.env};
    }
    return await manageApp(opts, target, {
      instance: cleanDir ? basename(cleanDir) : instance,
      display,
      release,
      env,
      runnerReady,
    });
  } catch (err) {
    await release();
    throw err;
  }
}

/**
 * Describe why a managed process failed to become ready.
 * @internal
 */
export async function launchFailure(
  run: ApkSimRun,
  command: 'instrument' | 'run',
  stderr: () => string,
): Promise<Error> {
  const message = (reason: string) => [reason, stderr().trim()].filter(Boolean).join(': ');
  if (run.process.isRunning) {
    return new errors.TimeoutError(message('Launch timed out'));
  }
  // Wait for the CLI's output streams to close before reading the last diagnostic.
  const {code, signal} = await run.exited;
  return new ApkSimCommandError(command, message('Launch failed (' + (signal ?? 'exit code ' + code) + ')'), {
    exitCode: code,
  });
}

function createSim(instance: string) {
  return ApkSim.create({instance, androidCli: process.env.ANDROID_CLI});
}

const reservedInstances = new Set<string>();

async function installedApk({apksimInstance, appPackage}: LaunchOptions) {
  const sim = await createSim(apksimInstance);
  // listPackages only returns names. A clean session also needs the APK path.
  const stdout = await sim.exec(['list', '--instance', sim.instance, '--json']);
  const pkg = JSON.parse(stdout).find((item: {packageName: string}) => item.packageName === appPackage);
  if (!pkg) {
    throw new ApkSimArgumentError('Package is not installed: ' + appPackage);
  }
  if (pkg.splits?.length) {
    throw new ApkSimArgumentError('Clean launch of split APKs requires noReset=true or a standalone APK');
  }
  const file = pkg.baseApk;
  if (
    typeof file !== 'string' ||
    !file.startsWith('/data/app/') ||
    file.includes('..') ||
    !file.endsWith('/base.apk')
  ) {
    throw new ApkSimOutputError('Unexpected installed APK path');
  }
  return join(dirname(socketPath(apksimInstance)), file);
}

interface LaunchResources {
  instance: string;
  display?: Awaited<ReturnType<typeof startDisplay>>;
  release: () => Promise<void>;
  env?: Record<string, string>;
  runnerReady?: () => boolean;
}

async function manageApp(opts: LaunchOptions, target: StartAppOptions, resources: LaunchResources) {
  const {instance, display, release, env, runnerReady} = resources;
  const path = socketPath(instance);
  const sim = await createSim(instance);
  const isInstalled = async (appId: string) => (await sim.listPackages()).includes(appId);
  const startApp = (options: StartAppOptions) =>
    startAndWait(sim, path, {...options, env, window: opts.apksimWindow}, runnerReady);
  let active: Awaited<ReturnType<typeof startApp>> | undefined;
  if (opts.autoLaunch === false) {
    await ensureStopped(path);
    if (target.app) {
      await sim.install(target.app);
    }
    if (!opts.appPackage || !(await isInstalled(opts.appPackage))) {
      throw new ApkSimArgumentError('Package is not installed: ' + opts.appPackage);
    }
  } else {
    active = await startApp(target);
  }

  return {
    path,
    isInstalled,
    display,
    get pid() {
      return active?.pid;
    },
    async terminate() {
      await active?.stopApp();
      active = undefined;
    },
    async restart() {
      await this.terminate();
      // activateApp always opens the launcher, even after starting a specific activity.
      const launcher = opts.appPackage
        ? {appPackage: opts.appPackage, profile: target.profile}
        : {...target, appActivity: undefined};
      active = await startApp(launcher);
    },
    async stop() {
      try {
        await this.terminate();
      } finally {
        await release();
      }
    },
  };
}

async function ensureStopped(path: string) {
  try {
    await request(path, 'ping');
  } catch (err) {
    if (['ENOENT', 'ECONNREFUSED'].includes((err as NodeJS.ErrnoException).code ?? '')) {
      return;
    }
    throw err;
  }
  throw new ApkSimEnvironmentError('Instance already running. Attach without app or appPackage');
}

async function readLaunchDump(path: string) {
  try {
    return await request(path, 'dump-views', LAUNCH_COMMAND_TIMEOUT_MS);
  } catch {
    // The process may still be starting its control socket.
    return null;
  }
}

function hasViewRoot(dump: Buffer): boolean {
  const {windows} = JSON.parse(dump.toString());
  return windows.some((window: {root?: object}) => window.root);
}

// @appium/apksim merges string overrides onto process.env. Clear other
// values on each launch, including restarts, without mutating the server.
const launchEnvironment = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'TMP',
  'TEMP',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'JAVA_HOME',
  'ANDROID_HOME',
  'ANDROID_SDK_ROOT',
  'ANDROID_USER_HOME',
  'ANDROID_AVD_HOME',
  'ANDROID_SDK_HOME',
  'XDG_RUNTIME_DIR',
  'XDG_CACHE_HOME',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'DISPLAY',
  'XAUTHORITY',
  'WAYLAND_DISPLAY',
]);

function managedEnvironment(overrides: StartAppOptions['env']) {
  const env = Object.fromEntries(
    Object.keys(process.env).map((key) => [
      key,
      launchEnvironment.has(process.platform === 'win32' ? key.toUpperCase() : key) ? (process.env[key] ?? '') : '',
    ]),
  );
  return {...env, ...overrides};
}

async function startAndWait(sim: ApkSim, path: string, options: StartAppOptions, runnerReady?: () => boolean) {
  await ensureStopped(path);
  let diagnostic = '';
  const onStderrLine = (line: string) => {
    diagnostic = (diagnostic + line + '\n').slice(-1000);
  };
  const command = runnerReady ? 'instrument' : 'run';
  const env = managedEnvironment(options.env);
  let run: ApkSimRun;
  if (runnerReady) {
    if (!options.appPackage) {
      throw new ApkSimArgumentError('WebView runner requires an installed appPackage');
    }
    run = await sim.startInstrumentation({
      component: WEBVIEW_RUNNER,
      extras: {appPackage: options.appPackage},
      env,
      onStderrLine,
    });
  } else {
    run = await sim.startApp({...options, env, onStderrLine});
  }

  async function stopApp() {
    if (run.process.isRunning) {
      // Instrumentation finishes when deleteSession closes the WebView bridge.
      if (!runnerReady) {
        await request(path, 'quit', LAUNCH_COMMAND_TIMEOUT_MS).catch(() => {});
      }
      await Promise.race([run.exited, wait(LAUNCH_COMMAND_TIMEOUT_MS, null, {ref: false})]);
    }
    await run.stop();
  }

  try {
    const ready = runnerReady ?? windowProbe(() => readLaunchDump(path), hasViewRoot);
    const state = await poll(
      async () => {
        if (!run.process.isRunning) {
          return 'exited';
        }
        return (await ready()) ? 'ready' : undefined;
      },
      LAUNCH_TIMEOUT_MS,
      runnerReady ? 50 : 40,
    );
    if (state === 'ready') {
      return {stopApp, pid: run.process.pid};
    }
    throw await launchFailure(run, command, () => diagnostic);
  } catch (err) {
    try {
      await run.stop();
    } catch (cleanup) {
      // A failed process-group signal must not hide why startup failed.
      if (err instanceof Error) {
        err.cause = err.cause == null ? cleanup : new AggregateError([err.cause, cleanup]);
      }
    }
    throw err;
  }
}
