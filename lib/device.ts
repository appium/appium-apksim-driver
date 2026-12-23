/**
 * Implements device commands shared by native and hybrid sessions.
 * Translate display, keyboard, alert, log and app-state requests into
 * simulator operations. ApkSimDriver supplies the active connection and
 * view tree. The managed process handle performs starts and stops.
 *
 * @module device
 */

import {BaseDriver, errors} from 'appium/driver.js';

import {
  APP_STATE,
  CAPABILITY_CONSTRAINTS,
  LOGCAT_LINES,
  MAX_WINDOW_DIMENSION,
  NATIVE_CONTEXT,
  POLL_INTERVAL_MS,
  KEYBOARD_HIDE_TIMEOUT_MS,
} from './constants.js';
import type {launch} from './launch.js';
import {poll, windowProbe} from './poll.js';
import {ScreenRecorder} from './recording.js';
import type {ControlSocket} from './socket.js';
import {focusedWindow, type Item, type Tree} from './source.js';

/** Device operations shared across native and hybrid sessions. */
export abstract class DeviceDriver extends BaseDriver<typeof CAPABILITY_CONSTRAINTS> {
  override desiredCapConstraints = CAPABILITY_CONSTRAINTS;
  process?: Awaited<ReturnType<typeof launch>>;
  packageName?: string;
  lastLogLines?: string[];
  abstract context: string;

  abstract command(line: string): Promise<Buffer>;
  abstract tree(): Promise<Tree>;
  abstract back(): Promise<void>;
  abstract getCurrentPackage(): Promise<string>;

  async configureEnvironment() {
    const {apksimNightMode: night, apksimSensorPose: pose} = this.opts;
    if (night !== undefined) {
      await this.command(night ? 'night yes' : 'night no');
      await this.waitForWindow();
    }
    if (pose) {
      await this.command('sensor pose ' + pose);
    }
  }

  async waitForWindow() {
    const timeout = 5000;
    const ready = windowProbe(
      () => this.command('dump-views'),
      (dump) => !!focusedWindow(JSON.parse(dump.toString()))?.root,
      timeout,
    );
    if (await poll(ready, timeout, 50)) {
      return;
    }
    throw new errors.UnknownError('No focused window after configuration change');
  }

  async readDisplay() {
    const {width, height, rotation, densityDpi} = JSON.parse((await this.command('display')).toString());
    return {width, height, rotation, densityDpi, orientation: width > height ? 'LANDSCAPE' : 'PORTRAIT'};
  }

  async getWindowRect() {
    const {width, height} = await this.readDisplay();
    return {x: 0, y: 0, width, height};
  }

  async getOrientation() {
    return (await this.readDisplay()).orientation;
  }

  async setOrientation(value: string) {
    const target = String(value).toUpperCase();
    if (!['PORTRAIT', 'LANDSCAPE'].includes(target)) {
      throw new errors.InvalidArgumentError('Invalid orientation');
    }
    const {rotation, orientation} = await this.readDisplay();
    if (orientation === target) {
      return;
    }
    await this.command(rotation % 180 ? 'rotate 0' : 'rotate 90');
    await this.waitForWindow();
    if ((await this.getOrientation()) !== target) {
      throw new errors.UnsupportedOperationError('Cannot rotate this profile');
    }
  }

  async setWindowRect(x: number, y: number, width: number, height: number) {
    if (
      [x, y].some((v) => v != null && v !== 0) ||
      ![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= MAX_WINDOW_DIMENSION)
    ) {
      throw new errors.InvalidArgumentError(
        `Expected origin (0, 0) and width/height from 1 to ${MAX_WINDOW_DIMENSION}`,
      );
    }
    await this.command('resize ' + width + ' ' + height);
    return this.getWindowRect();
  }

  async isKeyboardShown() {
    return JSON.parse((await this.command('input ime')).toString()).imeRequestedVisible === true;
  }

  async hideKeyboard() {
    if (!(await this.isKeyboardShown())) {
      return;
    }
    // Compose may ignore Escape. Tab can move focus, so only use it if the
    // IME stays visible. Back can finish the activity on ApkSim.
    for (const key of ['ESCAPE', 'TAB']) {
      await this.command('input key ' + key);
      if (await poll(async () => !(await this.isKeyboardShown()), KEYBOARD_HIDE_TIMEOUT_MS, POLL_INTERVAL_MS)) {
        return;
      }
    }
    throw new errors.UnsupportedOperationError('The keyboard is still visible after Escape and Tab');
  }

  async alert() {
    if (this.context !== NATIVE_CONTEXT) {
      throw new errors.UnsupportedOperationError();
    }
    const tree = await this.tree();
    const controls = new Map(
      tree.all.filter((item) => item.path.startsWith(tree.activePath + '.')).map((item) => [item.id, item]),
    );
    // AppCompat and Material inflate the title from the app's resources.
    const title =
      controls.get('android:id/alertTitle') ??
      controls.get(tree.packageName + ':id/alertTitle') ??
      tree.all.find((item) => item.path.startsWith(tree.activePath + '.') && item.id.endsWith(':id/alertTitle'));
    const message = controls.get('android:id/message');
    const positive = controls.get('android:id/button1');
    const negative = controls.get('android:id/button2');
    if (!positive && !negative && !title) {
      throw new errors.NoAlertOpenError();
    }
    return {
      positive,
      negative,
      text: [title, message]
        .map((item) => item?.view.text)
        .filter(Boolean)
        .join('\n'),
    };
  }

  async getAlertText() {
    return (await this.alert()).text;
  }

  async postAcceptAlert() {
    const {positive} = await this.alert();
    if (!positive) {
      throw new errors.UnsupportedOperationError('No positive button');
    }
    await this.tap(positive);
  }

  async postDismissAlert() {
    const {negative} = await this.alert();
    if (negative) {
      await this.tap(negative);
    } else {
      await this.back();
    }
  }

  override async getLogTypes() {
    return ['logcat'];
  }

  override async getLog(type: string) {
    if (type !== 'logcat') {
      throw new errors.InvalidArgumentError('Only logcat is supported');
    }
    const lines = (await this.command(`logcat -t ${LOGCAT_LINES}`)).toString().split(/\r?\n/).filter(Boolean);
    const previous = this.lastLogLines ?? [];
    this.lastLogLines = lines;
    // A repeated message is not a unique cursor. Match the overlap of the two log buffers.
    let overlap = Math.min(previous.length, lines.length);
    while (overlap > 0) {
      const start = previous.length - overlap;
      if (previous[start] === lines[0] && previous.slice(start).every((line, i) => line === lines[i])) {
        break;
      }
      overlap--;
    }
    const timestamp = Date.now();
    return lines.slice(overlap).map((message) => ({timestamp, level: 'ALL', message}));
  }

  async isAppInstalled(appId: string) {
    if (!this.process) {
      throw new errors.UnsupportedOperationError('A managed session is required');
    }
    return this.process.isInstalled(appId);
  }

  async queryAppState(appId: string) {
    if (this.opts.apksimWebViewRunner) {
      throw new errors.UnsupportedOperationError();
    }
    this.packageName ||= await this.getCurrentPackage();
    if (appId !== this.packageName) {
      if (this.process && !(await this.isAppInstalled(appId))) {
        return APP_STATE.NOT_INSTALLED;
      }
      throw new errors.UnsupportedOperationError('Only the session package is supported');
    }
    try {
      const response = await this.command('ping');
      return response.toString().trim() === 'pong' ? APP_STATE.FOREGROUND : APP_STATE.NOT_RUNNING;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!code || !['ENOENT', 'ECONNREFUSED', 'ECONNRESET'].includes(code)) {
        throw err;
      }
      if (this.process && !(await this.isAppInstalled(appId))) {
        return APP_STATE.NOT_INSTALLED;
      }
      return APP_STATE.NOT_RUNNING;
    }
  }

  async changeApp(appId: string, activate: boolean) {
    if (!this.process) {
      throw new errors.UnsupportedOperationError('A managed session is required');
    }
    const state = await this.queryAppState(appId);
    if (state === APP_STATE.NOT_INSTALLED) {
      throw new errors.InvalidArgumentError('Package is not installed: ' + appId);
    }
    const running = state === APP_STATE.FOREGROUND;
    if (activate === running) {
      return false;
    }
    // A failed encoder must not block app recovery.
    await this.recorder.finish().catch((err) => this.log.warn(String(err)));
    this.resetAppState();
    if (activate) {
      await this.process.restart();
      try {
        await this.configureEnvironment();
      } catch (err) {
        // A live socket would make the next activateApp skip configuration.
        this.closeControl();
        await this.process.terminate();
        throw err;
      }
    } else {
      await this.process.terminate();
    }
    return true;
  }

  async activateApp(appId: string) {
    await this.changeApp(appId, true);
  }

  async terminateApp(appId: string) {
    return this.changeApp(appId, false);
  }

  protected readonly recorder = new ScreenRecorder((message) => this.log.warn(message));
  protected control?: ControlSocket;

  protected abstract resetAppState(): void;

  protected closeControl() {
    this.control?.close();
    this.control = undefined;
  }

  protected async tap({view, bounds}: Item) {
    const [l, t, r, b] = bounds ?? [];
    if (!view.enabled || !(r > l && b > t)) {
      throw new errors.ElementNotInteractableError();
    }
    await this.command('input tap ' + Math.floor((l + r) / 2) + ' ' + Math.floor((t + b) / 2));
  }
}
