/**
 * Implement the mobile recording commands. A session owns one recording and
 * keeps its finished MP4 until stop, restart or session deletion. Headless
 * capture uses the same serialized socket as native commands. Windowed
 * capture never reads the control socket for frames.
 *
 * @module recording
 */
import {execFile, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {chmod, lstat, mkdir, mkdtemp, readFile, rename, rm, stat} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

import {errors} from 'appium/driver.js';
import {fs, net} from 'appium/support.js';

import {
  HEADLESS_FPS,
  WINDOW_FPS,
  RECORDING_DEFAULT_SECONDS,
  RECORDING_MAX_INLINE_BYTES,
  RECORDING_MAX_SECONDS,
  RECORDING_READY_MS,
  RECORDING_STOP_MS,
  MAX_WINDOW_DIMENSION,
} from './constants.js';
import type {launch} from './launch.js';

type Upload = NonNullable<Parameters<typeof net.uploadFile>[2]>;
/** Mobile recording settings and optional upload parameters. */
export interface RecordingOptions extends Pick<Upload, 'method' | 'headers' | 'fileFieldName' | 'formFields'> {
  remotePath?: string;
  user?: string;
  pass?: string;
  videoSize?: string;
  bitRate?: number | string;
  timeLimit?: number | string;
  forceRestart?: boolean;
  bugReport?: boolean;
}

/**
 * Validate client options and normalize numeric strings before changing recording state.
 * @internal
 */
export function recordingOptions(options: RecordingOptions): RecordingConfig {
  for (const name of ['forceRestart', 'bugReport'] as const) {
    if (options[name] != null && typeof options[name] !== 'boolean') {
      throw new errors.InvalidArgumentError(name + ' must be a boolean');
    }
  }
  for (const name of ['timeLimit', 'bitRate'] as const) {
    const value = options[name];
    if (value != null && typeof value !== 'number' && typeof value !== 'string') {
      throw new errors.InvalidArgumentError(name + ' must be a number or numeric string');
    }
  }
  const seconds = Number(options.timeLimit ?? RECORDING_DEFAULT_SECONDS);
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > RECORDING_MAX_SECONDS) {
    throw new errors.InvalidArgumentError('timeLimit must be between 1 and 1800 seconds');
  }
  const rate = Number(options.bitRate ?? 4000000);
  if (!Number.isSafeInteger(rate) || rate < 1 || rate > 100000000) {
    throw new errors.InvalidArgumentError('Invalid recording bitRate');
  }
  if (options.bugReport) {
    throw new errors.UnsupportedOperationError('Android screenrecord overlays are unavailable on ApkSim');
  }
  const size = options.videoSize;
  if (size != null) {
    if (
      typeof size !== 'string' ||
      !/^\d+x\d+$/.test(size) ||
      size.split('x').some((v) => Number(v) < 2 || Number(v) > MAX_WINDOW_DIMENSION || Number(v) % 2)
    ) {
      throw new errors.InvalidArgumentError('videoSize must be WIDTHxHEIGHT with positive even dimensions');
    }
  }
  return {seconds, rate, size};
}

/** Manage the active encoder and retain the finished clip for the session. */
export class ScreenRecorder {
  /** warn reports cleanup failures to the session log without interrupting recovery. */
  constructor(
    private readonly warn: (message: string) => void,
    private readonly startEncoder: typeof begin = begin,
  ) {}

  /** Return or upload the previous clip before starting a new recording. */
  async start(source: Source, options: RecordingOptions = {}) {
    const config = recordingOptions(options);
    // Check the new request before consuming a clip from a terminated app.
    const {window} = source;
    if (window && (!window.pid || (!window.display && process.platform !== 'darwin'))) {
      throw new errors.UnsupportedOperationError('Recording requires a running ApkSim window');
    }
    if (window && process.platform === 'darwin' && options.bitRate != null) {
      throw new errors.UnsupportedOperationError('ScreenCaptureKit controls its own bit rate');
    }
    if (options.forceRestart) {
      await this.discard();
    }
    // Upload or encode the old clip before the new encoder starts its time limit.
    // A completed upload is final even if startup fails. Retrying a POST could duplicate it.
    const previous = options.remotePath ? await this.stop(options) : await this.deliver(options);
    const dir = await mkdtemp(join(tmpdir(), 'apksim-video-'));
    const path = join(dir, 'screen.mp4');
    let stop;
    try {
      stop = await this.startEncoder(source, path, config);
    } catch (err) {
      await this.remove(dir);
      throw err;
    }
    // Keep the local Base64 source retrievable until the replacement has started.
    await this.release();
    this.active = {dir, path, stop};
    return previous;
  }

  /** Finalize without consuming the clip. Release incomplete recordings and propagate the failure. */
  async finish() {
    const recording = this.active;
    if (!recording) {
      return;
    }
    try {
      recording.stopped ??= recording.stop();
      await recording.stopped;
    } catch (err) {
      // Only a successfully finalized MP4 can be retried.
      await this.release();
      throw err;
    }
  }

  /** Consume the clip only after successful delivery so a failed upload can be retried. */
  async stop(options: RecordingOptions = {}) {
    const clip = await this.deliver(options);
    await this.release();
    return clip;
  }

  /** Drop the recording and log any failure without throwing during teardown or forced restart. */
  async discard() {
    await this.finish().catch((err) => this.warn('Discarding failed recording: ' + String(err)));
    await this.release();
  }

  private active?: {dir: string; path: string; stop: () => Promise<void>; stopped?: Promise<void>};

  private async deliver(options: RecordingOptions) {
    await this.finish();
    return this.active ? await result(this.active.path, options) : '';
  }

  private async release() {
    const recording = this.active;
    this.active = undefined;
    if (recording) {
      await this.remove(recording.dir);
    }
  }

  private async remove(dir: string) {
    await fs.rimraf(dir).catch((err) => this.warn('Could not remove recording directory: ' + String(err)));
  }
}

/**
 * Resolve the same compiled helper for window capture and the CI permission check.
 * @internal
 */
export async function macRecorderPath() {
  const source = fileURLToPath(new URL('../../macos/record.swift', import.meta.url));
  const hash = createHash('sha256')
    .update(await readFile(source))
    .digest('hex');
  const cache = join(homedir(), 'Library', 'Caches', 'appium-apksim-driver');
  const binary = join(cache, `record-${process.arch}-${hash}`);
  const pending = recorderBuilds.get(binary);
  if (pending) {
    return await pending;
  }
  const build = prepareRecorder(source, cache, binary);
  recorderBuilds.set(binary, build);
  try {
    return await build;
  } finally {
    recorderBuilds.delete(binary);
  }
}

const recorderBuilds = new Map<string, Promise<string>>();

async function prepareRecorder(source: string, cache: string, binary: string) {
  await mkdir(cache, {recursive: true, mode: 0o700});
  const dir = await lstat(cache);
  if (!dir.isDirectory() || dir.uid !== process.getuid?.() || (dir.mode & 0o077) !== 0) {
    throw new errors.UnknownError('Expected a private recorder cache directory: ' + cache);
  }
  const cached = await lstat(binary).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== 'ENOENT') {
      throw err;
    }
  });
  if (cached?.isFile() && cached.uid === dir.uid && (cached.mode & 0o777) === 0o700) {
    return binary;
  }
  // Other Appium processes may be compiling at the same time. Only publish a complete executable.
  const stage = await mkdtemp(join(cache, 'build-'));
  try {
    const output = join(stage, 'record');
    await promisify(execFile)('xcrun', ['swiftc', source, '-o', output], {timeout: 120_000});
    await chmod(output, 0o700);
    await rename(output, binary);
    return binary;
  } finally {
    await rm(stage, {recursive: true, force: true});
  }
}

async function result(path: string, options: RecordingOptions) {
  const {remotePath, user, pass, method, headers, fileFieldName, formFields} = options;
  if (!remotePath) {
    // Bound the finalized file before allocating the Base64 and JSON response.
    if ((await stat(path)).size > RECORDING_MAX_INLINE_BYTES) {
      throw new errors.InvalidArgumentError(
        'Recording exceeds 64 MiB. Retry stopRecordingScreen with remotePath or discard the clip with forceRestart.',
      );
    }
    return readFile(path, 'base64');
  }
  await net.uploadFile(path, remotePath, {
    method: method || 'PUT',
    headers,
    fileFieldName,
    formFields,
    auth: user && pass ? {user, pass} : undefined,
  });
  return '';
}

// The Android CLI can spawn the actual window owner in a descendant process.
async function windowOwners(root: number) {
  const {stdout} = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,ppid=']);
  const parents = new Map(
    stdout
      .trim()
      .split('\n')
      .map((line) => {
        const [pid, parent] = line.trim().split(/\s+/).map(Number);
        return [pid, parent] as const;
      }),
  );
  const owners = new Set([root]);
  for (const parent of owners) {
    for (const [pid, ppid] of parents) {
      if (ppid === parent) {
        owners.add(pid);
      }
    }
  }
  return [...owners].join(',');
}

interface Source {
  command: (line: string) => Promise<Buffer>;
  window?: Pick<Awaited<ReturnType<typeof launch>>, 'pid' | 'display'>;
}

interface RecordingConfig {
  seconds: number;
  rate: number;
  size: string | undefined;
}

async function startFfmpeg({window, command}: Source, path: string, config: RecordingConfig) {
  const {size, rate, seconds} = config;
  const display = window?.display;
  const scale = size ? 'scale=' + size.replace('x', ':') : 'scale=trunc(iw/2)*2:trunc(ih/2)*2';
  const args = ['-hide_banner', '-loglevel', 'error', '-progress', 'pipe:1'];
  if (display) {
    const area = await display.captureArea(String(await command('window')));
    args.push('-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(WINDOW_FPS), ...area);
  } else {
    args.push('-probesize', '32', '-analyzeduration', '1', '-threads', '1');
    args.push('-f', 'image2pipe', '-framerate', String(HEADLESS_FPS), '-c:v', 'png', '-i', 'pipe:0');
  }
  args.push('-t', String(seconds), '-an', '-vf', scale);
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-b:v', String(rate));
  args.push('-preset', 'veryfast', '-tune', 'zerolatency', '-threads', '2', path);
  return spawn('ffmpeg', args, {env: {...process.env, ...display?.env}});
}

async function spawnEncoder(source: Source, path: string, config: RecordingConfig) {
  const {window} = source;
  if (window && process.platform === 'darwin') {
    const binary = await macRecorderPath();
    // The managed app may have stopped while Swift was compiling.
    const {pid} = window;
    if (!pid) {
      throw new errors.UnsupportedOperationError('Recording requires a running ApkSim window');
    }
    return spawn(binary, [await windowOwners(pid), path, config.size ?? '', String(WINDOW_FPS)]);
  }
  return await startFfmpeg(source, path, config);
}

async function capture(
  child: Awaited<ReturnType<typeof spawnEncoder>>,
  command: Source['command'],
  ready: () => void,
  stopped: () => boolean,
) {
  while (!stopped() && child.exitCode == null && !child.stdin.destroyed) {
    const time = performance.now();
    const png = await command('screenshot');
    if (stopped() || child.stdin.destroyed) {
      return;
    }
    await new Promise<void>((resolve, reject) => child.stdin.write(png, (err) => (err ? reject(err) : resolve())));
    ready();
    await wait(Math.max(0, 1000 / HEADLESS_FPS - (performance.now() - time)), undefined, {ref: false});
  }
}

async function waitForFirstFrame(
  firstFrame: Promise<unknown>,
  closed: Promise<void>,
  getFailure: () => Error | undefined,
) {
  await Promise.race([
    firstFrame,
    once(AbortSignal.timeout(RECORDING_READY_MS), 'abort').then(() => {
      throw new errors.TimeoutError('Recorder startup timed out');
    }),
    closed.then(() => {
      throw getFailure() ?? new errors.UnknownError('No recording frames');
    }),
  ]);
}

async function begin(source: Source, path: string, config: RecordingConfig) {
  const {window, command} = source;
  const child = await spawnEncoder(source, path, config);
  const mac = window && process.platform === 'darwin';
  let diagnostic = '';
  let stopping = false;
  let failure: Error | undefined;
  let timer: NodeJS.Timeout | undefined;
  child.stderr.on('data', (chunk) => {
    diagnostic = (diagnostic + chunk).slice(0, 2500);
  });
  child.stdin.on('error', () => {}); // The exit status reports an encoder that closed its pipe.
  const closed = new Promise<void>((resolve) => {
    child.on('error', (err) => {
      failure = err;
    });
    child.once('close', (code) => {
      if (!failure && (code !== 0 || (mac && !stopping))) {
        failure = new errors.UnknownError('Recording ended unexpectedly: ' + diagnostic);
      }
      clearTimeout(timer);
      resolve();
    });
  });
  function finish() {
    if (stopping || child.exitCode != null || child.signalCode != null) {
      return;
    }
    stopping = true;
    clearTimeout(timer);
    child.stdin.end(window ? 'q\n' : undefined);
    timer = setTimeout(() => child.kill('SIGKILL'), RECORDING_STOP_MS).unref();
  }
  const firstFrame = window
    ? once(child.stdout, 'data')
    : new Promise<void>((resolve) => {
        void capture(child, command, resolve, () => stopping).catch((err) => {
          if (!stopping && child.exitCode == null) {
            failure = err;
          }
          finish();
        });
      });
  try {
    await waitForFirstFrame(firstFrame, closed, () => failure);
    child.stdout.resume();
    timer = setTimeout(finish, config.seconds * 1000).unref();
  } catch (err) {
    finish();
    await closed;
    throw new errors.UnknownError('Could not start recording: ' + (err as Error).message);
  }
  return async () => {
    finish();
    await closed;
    if (failure) {
      throw failure;
    }
  };
}
