/**
 * Coordinates the Appium session and routes commands by context.
 * Assign native element IDs, verify them against fresh snapshots and
 * dispatch input through the device or the control socket.
 * Delegate managed processes to launch.ts and DOM operations to webview.ts.
 *
 * @module driver
 */

import {posix} from 'node:path';

import {ApkSimArgumentError} from '@appium/apksim';
import {DeviceSettings, errors} from 'appium/driver.js';
import {PNG} from 'pngjs';

import {textCommands, type PinchArgs, type Source} from './actions.js';
import {
  CROP_PNG_OPTIONS,
  DEFAULT_APP_WAIT_MS,
  EDITOR_FOCUS_TIMEOUT_MS,
  ELEMENT_KEY,
  EXECUTE_METHOD_MAP,
  NATIVE_CONTEXT,
  NATIVE_STRATEGIES,
  PNG_END,
  PNG_HEADER,
  POLL_INTERVAL_MS,
  WEBVIEW_PREFIX,
} from './constants.js';
import {DeviceDriver} from './device.js';
import {ElementRegistry, elementRect} from './elements.js';
import {Gestures} from './gestures.js';
import {hasNativeLaunchOptions, launch, type LaunchOptions} from './launch.js';
import {poll} from './poll.js';
import type {RecordingOptions} from './recording.js';
import {ControlSocket, socketPath} from './socket.js';
import {isEditor, attribute, focusedWindow, locate, serialize, snapshot, type Tree} from './source.js';
import {findWeb, openBridge, webCommands, webStrategies} from './webview.js';

type ElementRef = Record<typeof ELEMENT_KEY, string>;

/** Appium entry point for native and WebView sessions. */
export class ApkSimDriver extends DeviceDriver {
  override locatorStrategies = NATIVE_STRATEGIES;
  path!: string;
  bridge?: Awaited<ReturnType<typeof openBridge>>;
  context = NATIVE_CONTEXT;

  static executeMethodMap = EXECUTE_METHOD_MAP;

  override settings = new DeviceSettings({enableMultiWindows: false}, async (name, value) => {
    if (name === 'enableMultiWindows') {
      if (typeof value !== 'boolean') {
        throw new errors.InvalidArgumentError('Expected boolean enableMultiWindows');
      }
      this.lastDump = undefined;
    }
  });

  override async createSession(...args: Parameters<DeviceDriver['createSession']>) {
    const session = await super.createSession(...args);
    try {
      if (this.opts.app || this.opts.appPackage) {
        await this.startManagedSession();
      } else {
        await this.attachToInstance();
      }
      return session;
    } catch (err) {
      await this.deleteSession(session[0]);
      if (err instanceof errors.InvalidArgumentError || err instanceof errors.SessionNotCreatedError) {
        throw err;
      }
      if (err instanceof ApkSimArgumentError) {
        throw new errors.InvalidArgumentError(err.message, err);
      }
      const cause = err as Error;
      throw new errors.SessionNotCreatedError('Cannot connect to apksim: ' + cause.message, cause);
    }
  }

  override async deleteSession(id?: string) {
    await this.recorder.discard();
    this.resetAppState();
    this.bridge?.close();
    this.bridge = undefined;

    try {
      await this.process?.stop();
    } finally {
      this.process = undefined;
      this.packageName = undefined;

      await super.deleteSession(id);
    }
  }

  command(line: string) {
    if (this.opts.apksimWebViewRunner) {
      throw new errors.UnsupportedOperationError('No native socket in instrumentation mode');
    }
    this.control ??= new ControlSocket(this.path);
    return this.control.request(line);
  }

  async tree(): Promise<Tree> {
    // Always query the simulator. Reuse parsing only for byte-identical snapshots.
    const dump = await this.command('dump-views');
    if (this.lastDump?.equals(dump)) {
      return this.lastTree!;
    }
    const tree = snapshot(JSON.parse(dump.toString()), this.settings.getSettings().enableMultiWindows);
    this.lastDump = dump;
    this.packageName ??= tree.packageName;
    this.lastTree = tree;
    return tree;
  }

  async webElement(command: keyof typeof webCommands, id: string, arg?: unknown) {
    return this.webBridge.run(webCommands[command], [{[ELEMENT_KEY]: id}, arg]);
  }

  async getName(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('getName', id);
    }
    return (await this.current(id)).cls;
  }

  async getContexts() {
    if (this.opts.apksimWebViewRunner) {
      return this.bridge?.connected ? [this.context] : [];
    }
    const names = [NATIVE_CONTEXT];
    if (this.bridge?.connected) {
      names.push(WEBVIEW_PREFIX + (await this.getCurrentPackage()));
    }
    return names;
  }

  async getCurrentContext() {
    return this.context;
  }

  async setContext(name: string | null) {
    name ??= NATIVE_CONTEXT;
    if (name === NATIVE_CONTEXT) {
      if (this.opts.apksimWebViewRunner) {
        throw new errors.NoSuchContextError();
      }
    } else if (!(await this.getContexts()).includes(name)) {
      throw new errors.NoSuchContextError();
    }
    this.context = name;
    this.locatorStrategies = name === NATIVE_CONTEXT ? NATIVE_STRATEGIES : webStrategies;
  }

  async execute(script: string | ((...args: never[]) => unknown), args: unknown[] = []) {
    if (typeof script !== 'string' || !script.startsWith('mobile:')) {
      // Only Execute Script uses the session timeout. Internal DOM commands
      // use the bridge default even when the client sets script to zero.
      return this.webBridge.run(script, args, this.scriptTimeoutMs);
    }
    // appium_lib_core omits the space after the prefix.
    return this.executeMethod('mobile: ' + script.slice('mobile:'.length).trim(), args);
  }

  async title() {
    return this.webBridge.run('return document.title');
  }

  async getUrl() {
    return this.webBridge.run('return location.href');
  }

  override async getPageSource() {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webBridge.run('return document.documentElement.outerHTML');
    }
    const tree = await this.tree();
    return (tree.xml ??= serialize(tree.root));
  }

  override async findElOrEls(strategy: string, selector: string, many: false, context?: string): Promise<ElementRef>;
  override async findElOrEls(strategy: string, selector: string, many: true, context?: string): Promise<ElementRef[]>;
  override async findElOrEls(
    strategy: string,
    selector: string,
    many: boolean,
    context?: string,
  ): Promise<ElementRef | ElementRef[]>;
  override async findElOrEls(
    strategy: string,
    selector: string,
    many: boolean,
    context?: string,
  ): Promise<ElementRef | ElementRef[]> {
    const nodes =
      (await poll(
        async () => {
          let matches;
          if (this.context === NATIVE_CONTEXT) {
            const tree = await this.tree();
            matches = locate(tree, strategy, selector, context ? this.elements.resolve(tree, context) : undefined);
          } else {
            matches = await findWeb(this.webBridge, strategy, selector, context ? {[ELEMENT_KEY]: context} : null);
          }
          return matches.length ? matches : undefined;
        },
        this.implicitWaitMs ?? 0,
        POLL_INTERVAL_MS,
      )) ?? [];
    if (this.context !== NATIVE_CONTEXT) {
      if (!many && !nodes.length) {
        throw new errors.NoSuchElementError();
      }
      return many ? nodes : nodes[0];
    }
    return many ? this.elements.references(nodes) : this.elements.reference(nodes[0]);
  }

  async active(): Promise<ElementRef> {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webBridge.run('return document.activeElement');
    }
    const tree = await this.tree();
    return this.elements.reference(
      tree.all.find(
        (item) =>
          item.view.focused &&
          item.view.hasWindowFocus !== false &&
          (item.path === tree.activePath || item.path.startsWith(tree.activePath + '.')),
      ),
    );
  }

  async back() {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webBridge.run('history.back()');
    }
    await this.command('back');
  }

  async waitForActivity() {
    const {
      appActivity,
      appPackage,
      appWaitPackage = appPackage,
      appWaitActivity = appActivity,
      appWaitDuration = DEFAULT_APP_WAIT_MS,
    } = this.opts;
    let lastWindow = '';
    const patterns = appWaitActivity?.split(',').map((name) => name.trim());
    const match = await poll(
      async () => {
        const {packageName, activity} = await this.windowInfo();
        lastWindow = `${packageName}/${activity}`;
        const full = activity?.startsWith('.') ? packageName + activity : activity;
        const packageReady = !appWaitPackage || packageName === appWaitPackage;
        const activityReady =
          !patterns ||
          (full &&
            patterns.some((pattern) =>
              posix.matchesGlob(full, pattern.startsWith('.') ? packageName + pattern : pattern),
            ));
        return packageReady && activityReady ? {packageName} : undefined;
      },
      appWaitDuration,
      POLL_INTERVAL_MS,
    );
    if (!match) {
      const expected = `${appWaitPackage ?? '*'}/${appWaitActivity ?? '*'}`;
      throw new errors.TimeoutError(`Timed out waiting for ${expected}. Last window was ${lastWindow}`);
    }
    return match.packageName;
  }

  async getCurrentPackage() {
    if (this.opts.apksimWebViewRunner) {
      return this.packageName!;
    }
    return (await this.windowInfo()).packageName;
  }

  async getCurrentActivity() {
    const {packageName, activity} = await this.windowInfo();
    if (packageName && activity?.startsWith(packageName + '.')) {
      return activity.slice(packageName.length);
    }
    return activity ?? null;
  }

  async current(id: string) {
    return this.elements.resolve(await this.tree(), id);
  }

  async getText(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('getText', id);
    }
    return attribute(await this.current(id), 'text');
  }

  async getAttribute(name: string, id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('getAttribute', id, name);
    }
    return attribute(await this.current(id), name);
  }

  async elementDisplayed(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('elementDisplayed', id);
    }
    try {
      await this.current(id);
      return true;
    } catch (err) {
      if (err instanceof errors.StaleElementReferenceError) {
        return false;
      }
      throw err;
    }
  }

  async elementSelected(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('elementSelected', id);
    }
    return !!(await this.current(id)).view.selected;
  }

  async elementEnabled(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('elementEnabled', id);
    }
    return !!(await this.current(id)).view.enabled;
  }

  async getElementScreenshot(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      throw new errors.NotImplementedError();
    }
    const {x: left, y: top, width, height} = await this.getElementRect(id);
    const frame = await this.command('screenshot');
    // Read the captured frame's IHDR dimensions. The display can resize after getElementRect.
    if (
      left === 0 &&
      top === 0 &&
      frame.subarray(0, PNG_HEADER.length).equals(PNG_HEADER) &&
      frame.subarray(-PNG_END.length).equals(PNG_END) &&
      frame.readUInt32BE(16) === width &&
      frame.readUInt32BE(20) === height
    ) {
      return frame.toString('base64');
    }
    const image = PNG.sync.read(frame);
    if (left < 0 || top < 0 || left + width > image.width || top + height > image.height) {
      throw new errors.UnableToCaptureScreen('Element bounds exceed the current screenshot');
    }
    const crop = new PNG({width, height});
    PNG.bitblt(image, crop, left, top, width, height, 0, 0);
    return PNG.sync.write(crop, {...CROP_PNG_OPTIONS}).toString('base64');
  }

  async getElementRect(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('getElementRect', id);
    }
    return elementRect(await this.current(id));
  }

  async click(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webElement('click', id);
    }
    await this.tap(await this.current(id));
  }

  async focusEditor(id: string) {
    const item = await this.current(id);
    const {view} = item;
    if (!view.enabled || !isEditor(view.class)) {
      throw new errors.ElementNotInteractableError();
    }
    if (!view.focused) {
      await this.tap(item);
    }
    const editor = await poll(
      async () => {
        const ime = JSON.parse((await this.command('input ime')).toString());
        // In Compose the host may report "none" until the first commitText.
        const active = (ime.connection && ime.connection !== 'none') || ime.lastStartInput?.includes('connection=true');
        if (active) {
          const current = (await this.current(id)).view;
          if (current.focused) {
            return current;
          }
        }
        return undefined;
      },
      EDITOR_FOCUS_TIMEOUT_MS,
      30,
    );
    if (editor) {
      return editor;
    }
    throw new errors.ElementNotInteractableError('No input connection for the requested field');
  }

  async setValue(text: string | string[] | null, id: string) {
    const value = Array.isArray(text) ? text.join('') : text;
    if (this.context !== NATIVE_CONTEXT) {
      if (value && /[\uE000-\uE05D]/u.test(value)) {
        throw new errors.UnsupportedOperationError('WebView send keys supports literal text only');
      }
      if (!(await this.webElement('value', id, value))) {
        throw new errors.ElementNotInteractableError();
      }
      return;
    }
    const commands = textCommands(value ?? '');
    await this.focusEditor(id);
    for (const command of commands) {
      await this.command(command);
    }
  }

  async clear(id: string) {
    if (this.context !== NATIVE_CONTEXT) {
      return this.setValue(null, id);
    }
    const editor = await this.focusEditor(id);
    const length = editor.text?.length ?? 0;
    if (length) {
      await this.command('input delete ' + length + ' ' + length);
    }
  }

  async mobilePinchOpenGesture(...args: PinchArgs) {
    await this.gestures.pinchArea(true, ...args);
  }

  async mobilePinchCloseGesture(...args: PinchArgs) {
    await this.gestures.pinchArea(false, ...args);
  }

  async performActions(actions: Source[]) {
    return this.gestures.performActions(actions);
  }

  async releaseActions() {
    // All supported sequences include their own release.
  }

  async mobileStartRecordingScreen(...args: unknown[]) {
    const options = recordingArgs('mobile: startRecordingScreen', args);
    if (this.opts.apksimWebViewRunner) {
      throw new errors.UnsupportedOperationError('Recording requires a native socket');
    }
    if (this.process && !this.process.pid) {
      throw new errors.UnsupportedOperationError('Activate the managed app before recording');
    }
    return this.recorder.start(
      {
        command: (line) => this.command(line),
        window: this.opts.apksimWindow ? this.process : undefined,
      },
      options,
    );
  }

  async mobileStopRecordingScreen(...args: unknown[]) {
    return this.recorder.stop(recordingArgs('mobile: stopRecordingScreen', args));
  }

  async getScreenshot() {
    return (await this.command('screenshot')).toString('base64');
  }

  protected resetAppState() {
    this.closeControl();
    this.elements.reset();
    this.lastDump = undefined;
    this.lastTree = undefined;
    this.lastLogLines = undefined;
    this.context = NATIVE_CONTEXT;
    this.locatorStrategies = NATIVE_STRATEGIES;
  }

  private readonly elements = new ElementRegistry();
  private readonly gestures = new Gestures(this, this.elements);
  private lastDump?: Buffer;
  private lastTree?: Tree;

  private get webBridge() {
    if (this.context === NATIVE_CONTEXT) {
      throw new errors.NotImplementedError();
    }
    if (!this.bridge) {
      throw new errors.NoSuchContextError();
    }
    return this.bridge;
  }

  private get hasActivityWait() {
    const {appWaitActivity, appWaitPackage, appWaitDuration} = this.opts;
    return Boolean(appWaitActivity || appWaitPackage || appWaitDuration != null);
  }

  private async attachToInstance() {
    const {apksimInstance, apksimWebViewRunner} = this.opts;
    if (hasNativeLaunchOptions(this.opts) || this.hasActivityWait || apksimWebViewRunner) {
      throw new errors.InvalidArgumentError('Launch options require a managed session');
    }
    this.path = socketPath(apksimInstance);
    await this.checkConnection();
  }

  private async startManagedSession() {
    this.assertFeatureEnabled('apksim_launch');
    const {appWaitDuration, apksimWebViewRunner, apksimWebView, appPackage, autoLaunch} = this.opts;
    if (appWaitDuration != null && (!Number.isSafeInteger(appWaitDuration) || appWaitDuration < 0)) {
      throw new errors.InvalidArgumentError('Expected non-negative integer appWaitDuration');
    }
    if (apksimWebViewRunner && this.hasActivityWait) {
      throw new errors.InvalidArgumentError('Activity waits require a native session');
    }

    if (apksimWebView || apksimWebViewRunner) {
      this.bridge = await openBridge((message) => this.log.warn(message));
    }
    const runnerReady = apksimWebViewRunner ? () => !!this.bridge?.connected : undefined;
    this.process = await launch(this.opts as LaunchOptions, this.bridge?.env, runnerReady);
    this.path = this.process.path;

    if (apksimWebViewRunner) {
      this.packageName = appPackage;
      this.context = WEBVIEW_PREFIX + appPackage;
      this.locatorStrategies = webStrategies;
      return;
    }
    if (autoLaunch === false) {
      this.packageName = appPackage;
      return;
    }

    await this.configureEnvironment();
    const focusedPackage = await this.waitForActivity();
    this.packageName = appPackage ?? focusedPackage;
    await this.checkConnection();
  }

  private async checkConnection() {
    const response = await this.command('ping');
    if (response.toString().trim() !== 'pong') {
      throw new errors.SessionNotCreatedError('Unexpected apksim response');
    }
  }

  private async windowInfo() {
    // Window titles use the same component names as dump-views. The activity
    // field may abbreviate the class, so preserve the title's spelling.
    const active = focusedWindow(JSON.parse((await this.command('windows')).toString()));
    if (active?.title?.includes('/')) {
      const [packageName, activity] = active.title.split('/');
      return {packageName, activity};
    }
    return this.tree();
  }
}

// Appium passes execute-method arguments in the order declared in the map.
function recordingArgs(
  command: 'mobile: startRecordingScreen' | 'mobile: stopRecordingScreen',
  args: unknown[],
): RecordingOptions {
  const names: readonly (keyof RecordingOptions)[] = EXECUTE_METHOD_MAP[command].params.optional;
  return Object.fromEntries(names.map((name, index) => [name, args[index]]));
}
