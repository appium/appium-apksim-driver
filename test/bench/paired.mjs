// Compare two driver builds on the very same running UI. Use separate Appium
// BaseDriver HTTP endpoints and alternate their request order each round.
import assert from 'node:assert/strict';
import {appendFileSync, writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

import {server} from '@appium/http-server';
import {routeConfiguringFunction} from 'appium/driver.js';

import {ApkSimDriver} from '../../build/lib/driver.js';
import {createRequest} from '../request.mjs';
import {prepare, startTrial} from '../simulator.mjs';
import {lookup} from './lookup.mjs';

const [baseline, file, mode] = process.argv.slice(2);
// CI reports individual request latencies. Keep the original 100-request batches for local comparisons.
const latency = mode === '--latency';
const {ApkSimDriver: Previous} = await import(pathToFileURL(resolve(baseline)));
const instance = 'pair-' + Date.now().toString(36);
const servers = [];
async function endpoint(Driver, port) {
  const driver = new Driver();
  const host = await server({
    routeConfiguringFunction: routeConfiguringFunction(driver),
    port,
    hostname: '127.0.0.1',
    basePath: '',
  });
  servers.push(host);
  const call = createRequest('http://127.0.0.1:' + port, 15000);
  const {sessionId} = await call('/session', {
    capabilities: {
      alwaysMatch: {platformName: 'Android', 'appium:automationName': 'ApkSim', 'appium:apksimInstance': instance},
      firstMatch: [{}],
    },
  });
  assert(sessionId);
  return (path, body, method) => call('/session/' + sessionId + path, body, method);
}

writeFileSync(file, '', {flag: 'wx'});
const sim = await prepare(instance);
const run = await startTrial(sim, 'socket', {timeoutSeconds: 180});
const clients = [];
try {
  clients.push(['before', await endpoint(Previous, 4795)]);
  clients.push(['after', await endpoint(ApkSimDriver, 4796)]);
  for (let index = 0; index <= (latency ? 4 : 12); index++) {
    for (const [backend, cmd] of clients) {
      const row = {backend, index};
      await lookup(cmd, row, latency ? 25 : undefined);
      appendFileSync(file, JSON.stringify(row) + '\n');
    }
    clients.reverse();
  }
} finally {
  await Promise.allSettled(clients.map(([, cmd]) => cmd('', undefined, 'DELETE')));
  await Promise.allSettled(servers.map((host) => host.close()));
  await run.stop();
}
