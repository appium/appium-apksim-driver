/**
 * Coordinates the Appium session and routes commands by context.
 * Assign native element IDs, verify them against fresh snapshots and
 * dispatch input through the device or the control socket.
 * Delegate managed processes to launch.ts and DOM operations to webview.ts.
 *
 * @module driver
 */

import {posix} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

import {ApkSimArgumentError} from '@appium/apksim';
import {DeviceSettings, errors} from 'appium/driver.js';
import {PNG} from 'pngjs';

import {
  areaPinch,
  pinchFromTouches,
  pinchSteps,
  type PinchArgs,
  durationOf,
  isElementMove,
  keyCommands,
  textCommands,
  isTouchSource,
  parseTouchSteps,
  type Source,
  type Step,
  type Touch,
} from './actions.js';
import {
  CROP_PNG_OPTIONS,
  DEFAULT_APP_WAIT_MS,
  EDITOR_FOCUS_TIMEOUT_MS,
  ELEMENT_KEY,
  EXECUTE_METHOD_MAP,
  MAX_ELEMENT_REFERENCES,
  NATIVE_CONTEXT,
  NATIVE_STRATEGIES,
  PNG_END,
  PNG_HEADER,
  POLL_INTERVAL_MS,
  WEBVIEW_PREFIX,
} from './constants.js';
import {DeviceDriver} from './device.js';
import {hasNativeLaunchOptions, launch, type LaunchOptions} from './launch.js';
import type {RecordingOptions} from './recording.js';
import {ControlSocket, socketPath} from './socket.js';
import {isEditor, attribute, focusedWindow, locate, serialize, snapshot, type Item, type Tree} from './source.js';
import {findWeb, openBridge, webCommands, webStrategies} from './webview.js';

export {parseTouch, type Source} from './actions.js';

type ElementRef = Record<typeof ELEMENT_KEY, string>;

type Gesture = number | {touch: Touch; refreshSteps?: Step[]};

function identity({view, inList}: Item) {
  const values = [view.class, view.resourceId, view.id, view.testTag, view.virtualId, view.desc];
  if (inList && !isEditor(view.class)) {
    values.push(view.text);
  }
  return JSON.stringify(values);
}

export class ApkSimDriver extends DeviceDriver {
  override locatorStrategies = NATIVE_STRATEGIES;
  path!: string;
  bridge?: Awaited<ReturnType<typeof openBridge>>;
  nextId = 0;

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

  override async deleteSession(id?: string) {
    await this.recorder.stop({}, true).catch((err) => this.log.warn(String(err)));
    this.closeControl();
    this.bridge?.close();
    this.bridge = undefined;
    this.context = NATIVE_CONTEXT;
    this.locatorStrategies = NATIVE_STRATEGIES;
    this.resetElements();
    try {
      await this.process?.stop();
    } finally {
      this.process = undefined;
      this.packageName = undefined;
      this.lastLogLines = undefined;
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

  private get webBridge() {
    if (this.context === NATIVE_CONTEXT) {
      throw new errors.NotImplementedError();
    }
    if (!this.bridge) {
      throw new errors.NoSuchContextError();
    }
    return this.bridge;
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

  resolve(tree: Tree, id: string) {
    const ref = this.refs.get(id);
    const item = ref && tree.all.find((item) => item.path === ref.path);
    if (!item || identity(item) !== ref.identity) {
      if (ref) {
        this.idsByPath.delete(ref.path);
      }
      this.refs.delete(id);
      throw new errors.StaleElementReferenceError();
    }
    return item;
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
    const deadline = performance.now() + (this.implicitWaitMs ?? 0);
    let nodes;
    for (;;) {
      if (this.context === NATIVE_CONTEXT) {
        const tree = await this.tree();
        nodes = locate(tree, strategy, selector, context ? this.resolve(tree, context) : undefined);
      } else {
        nodes = await findWeb(this.webBridge, strategy, selector, context ? {[ELEMENT_KEY]: context} : null);
      }
      const remaining = deadline - performance.now();
      if (nodes.length || !(remaining > 0)) {
        break;
      }
      await wait(Math.min(POLL_INTERVAL_MS, remaining));
    }
    if (this.context !== NATIVE_CONTEXT) {
      if (!many && !nodes.length) {
        throw new errors.NoSuchElementError();
      }
      return many ? nodes : nodes[0];
    }
    return many ? this.references(nodes) : this.reference(nodes[0]);
  }

  private reference(node?: Item) {
    if (!node) {
      throw new errors.NoSuchElementError();
    }
    return this.references([node])[0];
  }

  private references(nodes: Item[]) {
    const results = nodes.map((node) => {
      const signature = identity(node);
      const previous = this.idsByPath.get(node.path);
      if (previous && this.refs.get(previous)?.identity === signature) {
        return {[ELEMENT_KEY]: previous};
      }
      if (previous) {
        this.refs.delete(previous);
      }
      const id = String(++this.nextId);
      this.idsByPath.set(node.path, id);
      this.refs.set(id, {path: node.path, identity: signature});
      return {[ELEMENT_KEY]: id};
    });

    // An existing ID might occur late in the response. Evict only after collecting all IDs.
    if (this.refs.size > MAX_ELEMENT_REFERENCES) {
      const keep = new Set(results.map((ref) => ref[ELEMENT_KEY]));
      for (const [id, ref] of this.refs) {
        if (this.refs.size <= Math.max(MAX_ELEMENT_REFERENCES, keep.size)) {
          break;
        }
        if (keep.has(id)) {
          continue;
        }
        this.idsByPath.delete(ref.path);
        this.refs.delete(id);
      }
    }
    return results;
  }

  async active(): Promise<ElementRef> {
    if (this.context !== NATIVE_CONTEXT) {
      return this.webBridge.run('return document.activeElement');
    }
    const tree = await this.tree();
    return this.reference(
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

  async waitForActivity() {
    const {
      appActivity,
      appPackage,
      appWaitPackage = appPackage,
      appWaitActivity = appActivity,
      appWaitDuration = DEFAULT_APP_WAIT_MS,
    } = this.opts;
    const deadline = performance.now() + appWaitDuration;
    const patterns = appWaitActivity?.split(',').map((name) => name.trim());
    for (;;) {
      const {packageName, activity} = await this.windowInfo();
      const full = activity?.startsWith('.') ? packageName + activity : activity;
      const packageReady = !appWaitPackage || packageName === appWaitPackage;
      const activityReady =
        !patterns ||
        (full &&
          patterns.some((pattern) =>
            posix.matchesGlob(full, pattern.startsWith('.') ? packageName + pattern : pattern),
          ));
      if (packageReady && activityReady) {
        return packageName;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        const expected = `${appWaitPackage ?? '*'}/${appWaitActivity ?? '*'}`;
        throw new errors.TimeoutError(`Timed out waiting for ${expected}. Last window was ${packageName}/${activity}`);
      }
      await wait(Math.min(POLL_INTERVAL_MS, remaining));
    }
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
    return this.resolve(await this.tree(), id);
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
    return this.elementRect(await this.current(id));
  }

  private elementRect({bounds}: Item) {
    if (!bounds) {
      throw new errors.ElementNotInteractableError();
    }
    const [x, y, right, bottom] = bounds;
    return {x, y, width: right - x, height: bottom - y};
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
    const deadline = performance.now() + EDITOR_FOCUS_TIMEOUT_MS;
    do {
      const ime = JSON.parse((await this.command('input ime')).toString());
      // In Compose the host may report "none" until the first commitText.
      const active = (ime.connection && ime.connection !== 'none') || ime.lastStartInput?.includes('connection=true');
      if (active) {
        const current = (await this.current(id)).view;
        if (current.focused) {
          return current;
        }
      }
      await wait(30);
    } while (performance.now() < deadline);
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
    await this.pinchArea(true, ...args);
  }

  async mobilePinchCloseGesture(...args: PinchArgs) {
    await this.pinchArea(false, ...args);
  }

  private async pinchArea(open: boolean, ...args: PinchArgs) {
    if (this.context !== NATIVE_CONTEXT) {
      throw new errors.UnsupportedOperationError('Pinch gestures require the native context');
    }
    const [percent, elementId, left, top, width, height, speed] = args;
    if (elementId != null && (typeof elementId !== 'string' || !elementId)) {
      throw new errors.InvalidArgumentError('Expected a non-empty elementId');
    }
    const area = elementId == null ? {x: left, y: top, width, height} : this.elementRect(await this.current(elementId));
    const display = await this.readDisplay();
    // UA2 defaults to 1000 density-independent pixels per second.
    const pinch = areaPinch(open, area, percent, speed ?? (1000 * display.densityDpi) / 160);
    await this.sendPinch(pinch, display);
  }

  private async pinchActions(first: Source, second: Source) {
    const left = pinchSteps(first);
    const right = pinchSteps(second);
    const hasOrigins = left.some(isElementMove) || right.some(isElementMove);
    const resolve = async () => {
      const tree = hasOrigins ? await this.tree() : undefined;
      const a = this.resolveTouch(left, tree);
      const b = this.resolveTouch(right, tree);
      return {pinch: pinchFromTouches(a, b), delay: Math.max(a.start.duration, b.start.duration)};
    };
    const {pinch, delay} = await resolve();
    if (delay) {
      await wait(delay);
    }
    const current = delay && hasOrigins ? (await resolve()).pinch : pinch;
    await this.sendPinch(current, await this.readDisplay());
  }

  private async sendPinch(
    {x, y, from, to, duration}: ReturnType<typeof areaPinch>,
    display: {width: number; height: number},
  ) {
    const radius = Math.max(from, to);
    if (x - radius < 0 || x + radius >= display.width || y < 0 || y >= display.height) {
      throw new errors.MoveTargetOutOfBoundsError('Pinch extends outside the display');
    }
    await this.command(['input pinch', x, y, from, to, duration].join(' '));
  }

  async performActions(actions: Source[]) {
    if (this.context !== NATIVE_CONTEXT) {
      throw new errors.UnsupportedOperationError('W3C actions require the native context');
    }
    if (
      !Array.isArray(actions) ||
      !actions.length ||
      actions.some((source) => !Array.isArray(source?.actions) || source.actions.some((step) => !step?.type))
    ) {
      throw new errors.InvalidArgumentError('Expected valid input sources');
    }
    const [source, second] = actions;
    if (actions.length === 1 && source.type === 'key') {
      for (const command of keyCommands(source.actions)) {
        if (typeof command === 'number') {
          await wait(command);
        } else {
          await this.command(command);
        }
      }
      return;
    }
    if (!actions.every(isTouchSource)) {
      throw new errors.InvalidArgumentError('Expected a touch or key source');
    }
    if (actions.length > 1) {
      if (
        actions.length !== 2 ||
        typeof source.id !== 'string' ||
        typeof second.id !== 'string' ||
        source.id === second.id
      ) {
        throw new errors.InvalidArgumentError('Expected two distinct touch source IDs for a pinch');
      }
      return this.pinchActions(source, second);
    }

    const gestures = await this.prepareGestures(source);
    for (const gesture of gestures) {
      if (typeof gesture === 'number') {
        await wait(gesture);
        continue;
      }
      const {touch, refreshSteps} = gesture;
      const resolved = refreshSteps ? this.resolveTouch(refreshSteps, await this.tree()) : touch;
      await this.touch(resolved);
    }
  }

  // Validate the entire sequence before sending any input.
  private async prepareGestures(source: Source) {
    // No input or waits occur during validation. Resolve all origins against the same screen.
    const tree = source.actions.some(isElementMove) ? await this.tree() : undefined;
    const gestures: Gesture[] = [];
    let steps: Step[] = [];
    for (const step of source.actions) {
      if (!steps.length && step.type === 'pause') {
        gestures.push(durationOf(step));
        continue;
      }
      steps.push(step);
      if (step.type === 'pointerUp') {
        const touch = this.resolveTouch(steps, tree);
        // The initial move happens before pointerDown. Wait before refreshing element bounds.
        if (touch.start.duration) {
          gestures.push(touch.start.duration);
        }
        const refreshSteps = gestures.length > 0 && steps.some(isElementMove) ? steps : undefined;
        gestures.push({touch, refreshSteps});
        steps = [];
      }
    }
    if (steps.length) {
      throw new errors.InvalidArgumentError('Incomplete touch gesture');
    }
    return gestures;
  }

  private resolveTouch(steps: Step[], tree: Tree | undefined) {
    if (!tree) {
      return parseTouchSteps(steps);
    }
    const actions = steps.map((step) => {
      if (!isElementMove(step)) {
        return step;
      }
      const {x = 0, y = 0} = step;
      if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) {
        throw new errors.InvalidArgumentError('Expected integer offsets from the element center');
      }
      const rect = this.elementRect(this.resolve(tree, step.origin[ELEMENT_KEY]));
      return {
        ...step,
        origin: 'viewport',
        x: Math.floor(rect.x + rect.width / 2) + x,
        y: Math.floor(rect.y + rect.height / 2) + y,
      };
    });
    return parseTouchSteps(actions);
  }

  async touch({start, path}: Touch) {
    if (!path.length) {
      await this.command(`input tap ${start.x} ${start.y}`);
      return;
    }
    const [end] = path;
    if (path.length === 1 && typeof end !== 'number' && end.duration) {
      await this.command(['input swipe', start.x, start.y, end.x, end.y, end.duration].join(' '));
      return;
    }
    await this.command(`input down ${start.x} ${start.y}`);
    let current = start;
    try {
      for (const step of path) {
        if (typeof step === 'number') {
          await wait(step);
          continue;
        }
        const begin = performance.now();
        let progress;
        do {
          if (step.duration) {
            await wait(16);
          }
          progress = step.duration ? Math.min(1, (performance.now() - begin) / step.duration) : 1;
          const x = Math.round(current.x + (step.x - current.x) * progress);
          const y = Math.round(current.y + (step.y - current.y) * progress);
          await this.command(`input move ${x} ${y}`);
        } while (progress < 1);
        current = step;
      }
      await this.command(`input up ${current.x} ${current.y}`);
    } catch (error) {
      await this.command(`input cancel ${current.x} ${current.y}`).catch(() => {});
      throw error;
    }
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
}

// Appium passes execute-method arguments in the order declared in the map.
function recordingArgs(
  command: 'mobile: startRecordingScreen' | 'mobile: stopRecordingScreen',
  args: unknown[],
): RecordingOptions {
  const names: readonly (keyof RecordingOptions)[] = EXECUTE_METHOD_MAP[command].params.optional;
  return Object.fromEntries(names.map((name, index) => [name, args[index]]));
}
