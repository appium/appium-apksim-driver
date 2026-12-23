/** Resolve action origins and send complete gestures to ApkSim. @module gestures */
import {setTimeout as wait} from 'node:timers/promises';

import {errors} from 'appium/driver.js';

import {
  areaPinch,
  pinchFromTouches,
  pinchSteps,
  type PinchArgs,
  durationOf,
  isElementMove,
  keyCommands,
  isTouchSource,
  parseTouchSteps,
  type Source,
  type Step,
  type Touch,
} from './actions.js';
import {ELEMENT_KEY, NATIVE_CONTEXT} from './constants.js';
import type {DeviceDriver} from './device.js';
import {elementRect, type ElementRegistry} from './elements.js';
import type {Tree} from './source.js';

type Gesture = number | {touch: Touch; refreshSteps?: Step[]};

/** Executes gestures against the live display and session element registry. */
export class Gestures {
  constructor(
    private readonly device: DeviceDriver,
    private readonly elements: ElementRegistry,
  ) {}

  async pinchArea(open: boolean, ...args: PinchArgs) {
    if (this.device.context !== NATIVE_CONTEXT) {
      throw new errors.UnsupportedOperationError('Pinch gestures require the native context');
    }
    const [percent, elementId, left, top, width, height, speed] = args;
    if (elementId != null && (typeof elementId !== 'string' || !elementId)) {
      throw new errors.InvalidArgumentError('Expected a non-empty elementId');
    }
    const area =
      elementId == null
        ? {x: left, y: top, width, height}
        : elementRect(this.elements.resolve(await this.device.tree(), elementId));
    const display = await this.device.readDisplay();
    // UA2 defaults to 1000 density-independent pixels per second.
    const pinch = areaPinch(open, area, percent, speed ?? (1000 * display.densityDpi) / 160);
    await this.sendPinch(pinch, display);
  }

  async performActions(actions: Source[]) {
    if (this.device.context !== NATIVE_CONTEXT) {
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
          await this.device.command(command);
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
      const resolved = refreshSteps ? this.resolveTouch(refreshSteps, await this.device.tree()) : touch;
      await this.touch(resolved);
    }
  }

  private async touch({start, path}: Touch) {
    if (!path.length) {
      await this.device.command(`input tap ${start.x} ${start.y}`);
      return;
    }
    const [end] = path;
    if (path.length === 1 && typeof end !== 'number' && end.duration) {
      await this.device.command(['input swipe', start.x, start.y, end.x, end.y, end.duration].join(' '));
      return;
    }
    await this.device.command(`input down ${start.x} ${start.y}`);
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
          await this.device.command(`input move ${x} ${y}`);
        } while (progress < 1);
        current = step;
      }
      await this.device.command(`input up ${current.x} ${current.y}`);
    } catch (error) {
      await this.device.command(`input cancel ${current.x} ${current.y}`).catch(() => {});
      throw error;
    }
  }

  private async pinchActions(first: Source, second: Source) {
    const left = pinchSteps(first);
    const right = pinchSteps(second);
    const hasOrigins = left.some(isElementMove) || right.some(isElementMove);
    const resolve = async () => {
      const tree = hasOrigins ? await this.device.tree() : undefined;
      const a = this.resolveTouch(left, tree);
      const b = this.resolveTouch(right, tree);
      return {pinch: pinchFromTouches(a, b), delay: Math.max(a.start.duration, b.start.duration)};
    };
    const {pinch, delay} = await resolve();
    if (delay) {
      await wait(delay);
    }
    const current = delay && hasOrigins ? (await resolve()).pinch : pinch;
    await this.sendPinch(current, await this.device.readDisplay());
  }

  private async sendPinch(
    {x, y, from, to, duration}: ReturnType<typeof areaPinch>,
    display: {width: number; height: number},
  ) {
    const radius = Math.max(from, to);
    if (x - radius < 0 || x + radius >= display.width || y < 0 || y >= display.height) {
      throw new errors.MoveTargetOutOfBoundsError('Pinch extends outside the display');
    }
    await this.device.command(['input pinch', x, y, from, to, duration].join(' '));
  }

  // Validate the entire sequence before sending any input.
  private async prepareGestures(source: Source) {
    // No input or waits occur during validation. Resolve all origins against the same screen.
    const tree = source.actions.some(isElementMove) ? await this.device.tree() : undefined;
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
      const rect = elementRect(this.elements.resolve(tree, step.origin[ELEMENT_KEY]));
      return {
        ...step,
        origin: 'viewport',
        x: Math.floor(rect.x + rect.width / 2) + x,
        y: Math.floor(rect.y + rect.height / 2) + y,
      };
    });
    return parseTouchSteps(actions);
  }
}
