/**
 * Coordinates the Appium session and routes commands by context.
 * Assign native element IDs, verify them against fresh snapshots and
 * dispatch input through the device or the control socket.
 * Delegate managed processes to launch.ts and DOM operations to webview.ts.
 *
 * @module driver
 */

import {ApkSimArgumentError} from '@appium/apksim';
import {DeviceSettings, errors} from 'appium/driver.js';

import type {PinchArgs, Source} from './actions.js';
import {withContextCommands} from './commands/context.js';
import {withElementCommands} from './commands/element.js';
import {withInputCommands} from './commands/input.js';
import {withScreenshotCommands} from './commands/screenshot.js';
import {
  DEFAULT_APP_WAIT_MS,
  EDITOR_FOCUS_TIMEOUT_MS,
  ELEMENT_KEY,
  EXECUTE_METHOD_MAP,
  NATIVE_CONTEXT,
  NATIVE_STRATEGIES,
  POLL_INTERVAL_MS,
  WEBVIEW_PREFIX,
} from './constants.js';
import {DeviceDriver} from './device.js';
import {ElementRegistry} from './elements.js';
import {Gestures} from './gestures.js';
import {hasNativeLaunchOptions, launch, type LaunchOptions} from './launch.js';
import {poll} from './poll.js';
import type {RecordingOptions} from './recording.js';
import {ControlSocket, socketPath} from './socket.js';
import {isEditor, focusedWindow, locate, serialize, snapshot, type Tree} from './source.js';
import {findWeb, openBridge, webCommands, webStrategies} from './webview.js';
import {XPathEvaluator} from './xpath.js';

type ElementRef = Record<typeof ELEMENT_KEY, string>;

// oxlint-disable-next-line apksim/member-order -- ApkSimDriver extends this class through mixins.
class SessionDriver extends DeviceDriver {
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
      this.treeCache = undefined;
    }
  });

  override async createSession(...args: Parameters<DeviceDriver['createSession']>) {
    const session = await super.createSession(...args);
    this.xpath.close();
    this.xpath = new XPathEvaluator();
    try {
      this.deletion = undefined;
      if (!this.opts.apksimWebViewRunner) {
        this.xpath.prepare();
      }
      if (this.opts.app || this.opts.appPackage) {
        await this.startManagedSession();
      } else {
        await this.attachToInstance();
      }
      return session;
    } catch (err) {
      try {
        await this.deleteSession(session[0]);
      } catch (cleanup) {
        this.log.warn('Session cleanup failed after startup error: ' + String(cleanup));
      }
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
    // DELETE can bypass the command queue while a launch or encoder is starting.
    return (this.deletion ??= this.releaseSession(id));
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
    if (this.treeCache?.dump.equals(dump)) {
      return this.treeCache.tree;
    }
    const tree = snapshot(JSON.parse(dump.toString()), this.settings.getSettings().enableMultiWindows);
    this.packageName ??= tree.packageName;
    this.treeCache = {dump, tree};
    return tree;
  }

  async webElement<K extends keyof typeof webCommands>(
    command: K,
    id: string,
    arg?: unknown,
  ): Promise<ReturnType<(typeof webCommands)[K]>> {
    return this.webBridge.run(webCommands[command], [{[ELEMENT_KEY]: id}, arg]);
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
            matches = await locate(
              tree,
              strategy,
              selector,
              context ? this.elements.resolve(tree, context) : undefined,
              this.xpath,
            );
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
    const packages = appWaitPackage ? appWaitPackage.split(',').map((name) => name.trim()) : undefined;
    const patterns = activityPatterns(appWaitActivity);
    const match = await poll(
      async () => {
        const {packageName, activity} = await this.windowInfo();
        lastWindow = `${packageName}/${activity}`;
        if (packages && (!packageName || !packages.includes(packageName))) {
          return undefined;
        }
        const full = activity?.startsWith('.') ? packageName + activity : activity;
        const activityReady =
          !patterns || (full && patterns.some((pattern) => matchesActivity(packages ?? [packageName], full, pattern)));
        return activityReady ? {packageName} : undefined;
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
      if (!this.packageName) {
        throw new errors.NoSuchDriverError('WebView runner has no active package');
      }
      return this.packageName;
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

  override async changeApp(appId: string, activate: boolean) {
    return this.trackResourceChange(() => super.changeApp(appId, activate));
  }

  async mobileStartRecordingScreen(...args: unknown[]) {
    const options = this.recordingArgs('mobile: startRecordingScreen', args);
    if (this.opts.apksimWebViewRunner) {
      throw new errors.UnsupportedOperationError('Recording requires a native socket');
    }
    return this.trackResourceChange(() => {
      // An earlier queued app change may have started or stopped the process.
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
    });
  }

  async mobileStopRecordingScreen(...args: unknown[]) {
    return this.trackResourceChange(() => this.recorder.stop(this.recordingArgs('mobile: stopRecordingScreen', args)));
  }

  private deletion?: Promise<void>;
  private resourceChange?: Promise<void>;
  private xpath = new XPathEvaluator();
  private readonly elements = new ElementRegistry();
  private readonly gestures = new Gestures(this, this.elements);
  private treeCache?: {dump: Buffer; tree: Tree};

  private async releaseSession(id?: string) {
    this.xpath.close();
    if (this.resourceChange) {
      await this.resourceChange;
    }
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

  // Appium passes execute-method arguments in the order declared in the map.
  private recordingArgs(
    command: 'mobile: startRecordingScreen' | 'mobile: stopRecordingScreen',
    args: unknown[],
  ): RecordingOptions {
    const names: readonly (keyof RecordingOptions)[] = EXECUTE_METHOD_MAP[command].params.optional;
    const options: RecordingOptions = Object.fromEntries(names.map((name, index) => [name, args[index]]));
    if (options.remotePath) {
      this.assertFeatureEnabled('apksim_recording_upload');
    }
    return options;
  }

  protected resetAppState() {
    this.closeControl();
    this.elements.reset();
    this.treeCache = undefined;
    this.lastLogLines = undefined;
    this.context = NATIVE_CONTEXT;
    this.locatorStrategies = NATIVE_STRATEGIES;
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
    activityPatterns(this.opts.appWaitActivity ?? this.opts.appActivity);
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

  private async trackResourceChange<T>(start: () => Promise<T>) {
    if (this.deletion) {
      throw new errors.NoSuchDriverError('Session is closing');
    }
    // A second start must not overwrite the first app handle or encoder.
    // Only signal completion here. The caller receives the result or error.
    const before = this.resourceChange;
    const done = Promise.withResolvers<void>();
    this.resourceChange = done.promise;
    try {
      if (before) {
        await before;
        if (this.deletion) {
          throw new errors.NoSuchDriverError('Session is closing');
        }
      }
      return await start();
    } finally {
      if (this.resourceChange === done.promise) {
        this.resourceChange = undefined;
      }
      done.resolve();
    }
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

/** Appium entry point for native and WebView sessions. */
export class ApkSimDriver extends withScreenshotCommands(
  withInputCommands(withElementCommands(withContextCommands(SessionDriver))),
) {}

function activityPatterns(value?: string) {
  if (value && (value.length > 4096 || /[{}]/.test(value))) {
    throw new errors.InvalidArgumentError('appWaitActivity supports up to 4096 characters and no braces');
  }
  return value?.split(',').flatMap((entry) => {
    const name = entry.trim();
    // Like appium-adb, accept package/.Activity and package/other.Activity.
    const slash = name.indexOf('/');
    if (slash < 0) {
      return [name];
    }
    const activity = name.slice(slash + 1);
    const pkg = name.slice(0, slash);
    return activity.startsWith('.') ? [pkg + activity] : [activity, pkg + '.' + activity];
  });
}

// Only '*' is a wildcard. Consume literal segments in order without glob expansion.
function matchesName(name: string, pattern: string) {
  if (!pattern.includes('*')) {
    return name === pattern;
  }
  const parts = pattern.split('*');
  const first = parts.shift() ?? '';
  const last = parts.pop() ?? '';
  if (!name.startsWith(first) || !name.endsWith(last)) {
    return false;
  }
  let offset = first.length;
  for (const part of parts) {
    const index = name.indexOf(part, offset);
    if (index < 0) {
      return false;
    }
    offset = index + part.length;
  }
  return offset <= name.length - last.length;
}

function matchesActivity(packages: string[], full: string, pattern: string) {
  if (!pattern.startsWith('.') && matchesName(full, pattern)) {
    return true;
  }
  if (packages.some((pkg) => pattern.startsWith(pkg + '.'))) {
    return false;
  }
  // A build suffix can make the focused package differ from the activity's namespace.
  const relative = pattern.startsWith('.') ? pattern : `.${pattern}`;
  return packages.some((pkg) => matchesName(full, pkg + relative));
}
