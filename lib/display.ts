/**
 * Own the private Linux display for a windowed session. Xvfb chooses a
 * free display number. Only the managed simulator and recorder receive
 * its credentials. Never fall back to the server's desktop.
 *
 * @module display
 */
import {execFile, spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {promisify} from 'node:util';

import {errors} from 'appium/driver.js';
import {fs} from 'appium/support.js';

import {RECORDING_STOP_MS} from './constants.js';

/** Start a private Xvfb server and return its capture bounds and cleanup handle. */
export async function startDisplay() {
  const dir = await mkdtemp(join(tmpdir(), 'apksim-display-'));
  const auth = join(dir, 'Xauthority');
  const authorize = displayAuthorizer(auth);
  let stopServer: (() => Promise<void>) | undefined;
  const stop = async () => {
    try {
      await stopServer?.();
    } finally {
      await fs.rimraf(dir);
    }
  };
  try {
    await writeFile(auth, '', {mode: 0o600});
    await authorize(':0');
    const {server, stop: stopXvfb} = spawnDisplay(auth);
    stopServer = stopXvfb;
    const [output] = await Promise.race([
      once(server.stdout, 'data', {signal: AbortSignal.timeout(RECORDING_STOP_MS)}),
      once(server, 'exit').then(() => {
        throw new errors.UnknownError('Xvfb failed to start');
      }),
    ]);
    const number = String(output).trim();
    if (!/^\d+$/.test(number)) {
      throw new errors.UnknownError('Invalid Xvfb display number');
    }
    const DISPLAY = ':' + number;
    if (number !== '0') {
      await authorize(DISPLAY);
    }
    const env = {DISPLAY, XAUTHORITY: auth, SDL_VIDEODRIVER: 'x11'};
    return {
      env,
      async captureArea(windowInfo: string) {
        const id = windowInfo.match(/\bx11=(0x[0-9a-f]+)/i)?.[1];
        if (!id || server.exitCode != null || server.signalCode != null) {
          throw new errors.UnknownError('Missing ApkSim X11 window');
        }
        const {stdout} = await exec('xwininfo', ['-id', id], {
          env: {...process.env, ...env, LC_ALL: 'C'},
          timeout: RECORDING_STOP_MS,
        });
        const geometry = stdout.match(/-geometry (\d+x\d+)\+(\d+)\+(\d+)/);
        if (!geometry) {
          throw new errors.UnknownError('Cannot resolve the ApkSim window bounds');
        }
        const [, size, x, y] = geometry;
        return ['-video_size', size, '-i', DISPLAY + '+' + x + ',' + y];
      },
      stop,
    };
  } catch (err) {
    await stop();
    throw new errors.UnknownError('Cannot start private Xvfb display: ' + (err as Error).message);
  }
}

const exec = promisify(execFile);

function displayAuthorizer(auth: string) {
  const cookie = randomBytes(16).toString('hex');
  // Xvfb loads the cookie before it reports its allocated display.
  const authorize = async (display: string) => {
    const child = spawn('xauth', ['-q', '-f', auth, 'source', '-'], {
      timeout: RECORDING_STOP_MS,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    child.stdin.on('error', () => {});
    child.stdin.end('add ' + display + ' . ' + cookie + '\n');
    const [code] = await once(child, 'exit');
    if (code !== 0) {
      throw new errors.UnknownError('Cannot set X11 credentials');
    }
  };

  return authorize;
}

function spawnDisplay(auth: string) {
  const server = spawn(
    'Xvfb',
    ['-displayfd', '1', '-screen', '0', '1080x2400x24', '-nolisten', 'tcp', '-auth', auth, '-noreset'],
    {detached: true},
  );
  server.stderr.resume();
  const closed = new Promise<void>((resolve) => server.once('close', () => resolve()));
  const stop = async () => {
    const signal = (name: NodeJS.Signals) => {
      if (!server.pid || server.exitCode != null || server.signalCode != null) {
        return;
      }
      try {
        process.kill(-server.pid, name);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ESRCH') {
          throw err;
        }
      }
    };
    signal('SIGTERM');
    const timer = setTimeout(() => signal('SIGKILL'), RECORDING_STOP_MS);
    await closed;
    clearTimeout(timer);
  };

  return {server, stop};
}
