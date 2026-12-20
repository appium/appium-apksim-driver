import {setTimeout as delay} from 'node:timers/promises';

import {ApkSim} from '@appium/apksim';

import {launchFailure} from '../build/lib/launch.js';
import {request, socketPath} from '../build/lib/socket.js';
import {createRequest} from './request.mjs';

export async function prepare(instance, apks = []) {
  const sim = await ApkSim.create({instance, androidCli: process.env.ANDROID_CLI, execTimeout: 60000});
  for (const apk of apks) {
    await sim.install(apk);
  }
  return sim;
}

export async function startTrial(sim, backend, {timeoutSeconds, profile, port, marker = '"Ready"'}) {
  const socket = backend === 'socket';
  let diagnostic = '';
  const onStderrLine = (line) => {
    diagnostic = (diagnostic + line + '\n').slice(-1500);
  };
  const run = socket
    ? await sim.startApp({app: process.env.APKSIM_APP, profile, timeoutSeconds, onStderrLine})
    : await sim.startInstrumentation({
        component: process.env.APKSIM_RUNNER,
        extras: {disableAnalytics: 'true', ...(port && {benchPort: String(port)})},
        timeoutSeconds,
        onStderrLine,
      });
  try {
    const call = createRequest('http://127.0.0.1:' + (port ?? 6790), 1000);
    const ready = socket
      ? async () => (await request(socketPath(sim.instance), 'dump-views')).includes(marker)
      : async () => (await call('/status')).ready;
    const deadline = performance.now() + 60000;
    while (run.process.isRunning && performance.now() < deadline) {
      if (await ready().catch(() => false)) {
        return run;
      }
      await delay(50);
    }
    throw await launchFailure(run, socket ? 'run' : 'instrument', () => diagnostic);
  } catch (err) {
    await run.stop();
    throw err;
  }
}
