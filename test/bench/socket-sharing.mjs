// Run against a dedicated, running instance. The probe only reads the
// hierarchy and sends pings, but sustained polling can delay other clients.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {ControlSocket, socketPath} from '../../build/lib/socket.js';

const [instance, baseline] = process.argv.slice(2);
const path = socketPath(instance);
const {request: previous} = await import(pathToFileURL(baseline));
const client = new ControlSocket(path);
const exec = promisify(execFile);

async function pingCli() {
  const {stdout} = await exec(process.env.ANDROID_CLI, ['--no-metrics', 'apksim', '--', 'ctl', instance, 'ping'], {
    env: {...process.env, ANDROID_CLI_APKSIM: '1'},
    timeout: 10000,
  });
  return stdout;
}

async function measure(send, mode, index) {
  await send('dump-views');
  let active = true;
  async function poll() {
    while (active) {
      await send('dump-views');
    }
  }
  const polling = mode === 'idle' ? undefined : poll();
  try {
    // Vary the phase so the peer doesn't always arrive at a reconnect.
    if (mode === 'busy') {
      await wait((index * 29) % 97);
    }
    const start = performance.now();
    const reply = mode === 'cli' ? await pingCli() : await previous(path, 'ping');
    const ms = performance.now() - start;
    assert.equal(String(reply).trim(), 'pong');
    return ms;
  } finally {
    active = false;
    await polling;
  }
}

try {
  for (const mode of ['idle', 'busy', 'cli']) {
    const samples = mode === 'cli' ? 6 : 15;
    const builds = [
      ['before', (line) => previous(path, line)],
      ['after', (line) => client.request(line)],
    ];
    for (let index = 0; index < samples; index++) {
      for (const [build, send] of builds) {
        const ms = await measure(send, mode, index);
        console.log(JSON.stringify({mode, build, index, ms}));
        await wait(35);
      }
      builds.reverse();
    }
  }
} finally {
  client.close();
}
assert.equal(String(await previous(path, 'ping')).trim(), 'pong');
