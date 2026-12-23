/**
 * Parses W3C touch sequences and key pairs without device I/O.
 * Resolve pointer-relative coordinates and validate timing and key values.
 * The driver resolves element origins from live bounds, splits gestures
 * and dispatches them only after validating the entire sequence.
 *
 * @module actions
 */

import {errors} from 'appium/driver.js';

import {ELEMENT_KEY, MAX_ACTION_DURATION_MS, SPECIAL_KEYS} from './constants.js';

/** One action in a WebDriver input source. */
export interface Step {
  type: string;
  origin?: string | Record<string, string>;
  button?: number;
  value?: string;
  duration?: number;
  x?: number;
  y?: number;
}

/** Ordered actions from a single pointer or keyboard. */
export interface Source {
  id?: string;
  type: string;
  parameters?: {pointerType?: string};
  actions: Step[];
}

type Point = {x: number; y: number; duration: number};

/** A validated press position followed by moves and pauses until release. */
export interface Touch {
  start: Point;
  path: (Point | number)[];
}

/** Narrow an element-relative move to one with a usable W3C element ID. */
export function isElementMove(step: Step): step is Step & {origin: Record<string, string>} {
  if (step.type !== 'pointerMove' || typeof step.origin !== 'object') {
    return false;
  }
  const id = step.origin?.[ELEMENT_KEY];
  return typeof id === 'string' && id.length > 0;
}

/** Read a bounded action duration in milliseconds, defaulting to zero. */
export function durationOf(step: Pick<Step, 'duration'>) {
  const {duration = 0} = step;
  if (!Number.isInteger(duration) || duration < 0 || duration > MAX_ACTION_DURATION_MS) {
    throw new errors.InvalidArgumentError(`Expected a duration of 0–${MAX_ACTION_DURATION_MS} ms`);
  }
  return duration;
}

/** Identify nonempty touch sequences supported by the native gesture executor. */
export function isTouchSource(source: Source) {
  return source?.type === 'pointer' && source.parameters?.pointerType === 'touch' && !!source.actions?.length;
}

/** Parse a single complete touch source without sending device commands. */
export function parseTouch(actions: Source[]): Touch {
  if (actions.length !== 1 || !isTouchSource(actions[0])) {
    throw new errors.InvalidArgumentError('Expected one complete touch gesture');
  }
  return parseTouchSteps(actions[0].actions);
}

/** Resolve relative moves and validate the entire gesture before sending a touch. */
export function parseTouchSteps(steps: Step[]): Touch {
  const [first, down] = steps;
  const up = steps.at(-1);
  if (down?.type !== 'pointerDown' || down.button !== 0 || up?.type !== 'pointerUp' || up.button !== 0) {
    throw new errors.InvalidArgumentError('Expected one complete touch gesture');
  }
  const start = moveTo(first);
  const path: Touch['path'] = [];
  let current = start;
  for (const step of steps.slice(2, -1)) {
    if (step.type === 'pause') {
      path.push(durationOf(step));
    } else {
      current = moveTo(step, current);
      path.push(current);
    }
  }
  return {start, path};
}

// Selenium Ruby pads the second pointer with zero-length pauses after release.
/** Strip Selenium padding after the finger has been released. */
export function pinchSteps({actions}: Source) {
  let end = actions.length;
  while (end && actions[end - 1].type === 'pause' && durationOf(actions[end - 1]) === 0) {
    end--;
  }
  return end === actions.length ? actions : actions.slice(0, end);
}

// ApkSim moves both fingers horizontally about a fixed, integer center.
// Reject trajectories that would move a different part of the screen.
/** Convert two symmetric horizontal paths into a single ApkSim pinch. */
export function pinchFromTouches(a: Touch, b: Touch) {
  const [left, right] = a.start.x < b.start.x ? [a, b] : [b, a];
  const [l] = left.path;
  const [r] = right.path;
  const x = (left.start.x + right.start.x) / 2;
  const y = left.start.y;
  if (
    left.path.length !== 1 ||
    right.path.length !== 1 ||
    typeof l === 'number' ||
    typeof r === 'number' ||
    !Number.isSafeInteger(x) ||
    left.start.x >= right.start.x ||
    l.x >= r.x ||
    l.x === left.start.x ||
    l.x + r.x !== 2 * x ||
    right.start.y !== y ||
    l.y !== y ||
    r.y !== y ||
    l.duration !== r.duration
  ) {
    throw new errors.UnsupportedOperationError('Expected one symmetric horizontal pinch with equal move durations');
  }
  return {x, y, from: right.start.x - x, to: r.x - x, duration: l.duration};
}

/** Mobile pinch arguments in Appium execute-method order. */
export type PinchArgs = [
  percent: number,
  elementId?: string,
  left?: number,
  top?: number,
  width?: number,
  height?: number,
  speed?: number,
];

/** Calculate the distances and duration for a pinch within the requested area. */
export function areaPinch(
  open: boolean,
  area: {x?: number; y?: number; width?: number; height?: number},
  percent: number,
  speed: number,
) {
  const {x, y, width, height} = area;
  if (
    x == null ||
    y == null ||
    width == null ||
    height == null ||
    ![x, y, width, height].every(Number.isFinite) ||
    x < 0 ||
    y < 0 ||
    width < 5 ||
    height < 1
  ) {
    throw new errors.InvalidArgumentError('Provide an elementId or a valid pinch rectangle');
  }
  if (!Number.isFinite(percent) || percent <= 0 || percent > 1) {
    throw new errors.InvalidArgumentError('Pinch percent must be in (0, 1]');
  }
  if (!Number.isFinite(speed) || speed <= 0) {
    throw new errors.InvalidArgumentError('Pinch speed must be positive');
  }

  // Keep the two contacts distinct and inside the horizontal bounds.
  const center = Math.floor(x + width / 2);
  const radius = Math.min(center - Math.ceil(x), Math.ceil(x + width) - 1 - center);
  if (radius < 2) {
    throw new errors.InvalidArgumentError('Pinch area is too small');
  }
  const outer = Math.max(2, Math.round(radius * percent));
  const duration = Math.max(1, Math.round((1000 * (outer - 1)) / speed));
  durationOf({duration});
  return {
    x: center,
    y: Math.floor(y + height / 2),
    from: open ? 1 : outer,
    to: open ? outer : 1,
    duration,
  };
}

/** Convert WebDriver special keys while keeping contiguous Unicode text in one IME commit. */
export function textCommands(text: string) {
  const commands: string[] = [];
  for (const part of text.split(/([\uE000-\uE05D])/u)) {
    if (!part) {
      continue;
    }
    const key = SPECIAL_KEYS.get(part);
    if (key) {
      commands.push('input key ' + key);
    } else if (part[0] >= '\uE000' && part[0] <= '\uE05D') {
      throw new errors.InvalidArgumentError('Unsupported special key');
    } else {
      commands.push('input text ' + JSON.stringify(part));
    }
  }
  return commands;
}

/** Validate the entire source before sending input, including WebdriverIO's grouped downs and pause. */
export function keyCommands(steps: Step[]) {
  const commands: (string | number)[] = [];
  const pending = new Map<string, number>();
  for (const step of steps) {
    if (step.type === 'pause') {
      commands.push(durationOf(step));
      continue;
    }
    const {value} = step;
    if (typeof value !== 'string' || Array.from(value).length !== 1) {
      throw new errors.InvalidArgumentError('Expected a single key');
    }
    const count = pending.get(value) ?? 0;
    if (step.type === 'keyDown') {
      commands.push(...textCommands(value));
      pending.set(value, count + 1);
    } else if (step.type === 'keyUp' && count) {
      if (count === 1) {
        pending.delete(value);
      } else {
        pending.set(value, count - 1);
      }
    } else {
      throw new errors.InvalidArgumentError('Unmatched key action');
    }
  }
  if (pending.size) {
    throw new errors.InvalidArgumentError('Missing keyUp');
  }
  return commands;
}

function moveTo(step: Step, previous?: Point): Point {
  const {origin = 'viewport', x, y} = step;
  if (
    step.type !== 'pointerMove' ||
    typeof x !== 'number' ||
    !Number.isSafeInteger(x) ||
    typeof y !== 'number' ||
    !Number.isSafeInteger(y)
  ) {
    throw new errors.InvalidArgumentError('Expected a viewport move or an offset from a previous move');
  }
  let left = x;
  let top = y;
  if (origin === 'pointer' && previous) {
    left += previous.x;
    top += previous.y;
  } else if (origin !== 'viewport') {
    throw new errors.InvalidArgumentError('Relative touch moves require a previous position');
  }
  if (![left, top].every((v) => Number.isSafeInteger(v) && v >= 0)) {
    throw new errors.InvalidArgumentError('Invalid touch coordinates');
  }
  return {x: left, y: top, duration: durationOf(step)};
}
