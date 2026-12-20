import {once} from 'node:events';
import {createServer} from 'node:net';

import {request, socketPath} from '../../build/lib/socket.js';
import {snapshot} from '../../build/lib/source.js';

const path = socketPath(process.argv[2]);
const dump = await request(path, 'dump-views');
const parsed = JSON.parse(dump.toString());
const tree = snapshot(parsed);
const frame = Buffer.concat([Buffer.from('OK ' + dump.length + '\n'), dump]);
const server = createServer({allowHalfOpen: true}, (socket) => {
  socket.resume();
  socket.on('end', () => socket.end(frame));
});
server.listen({path: '\0apksim-replay-' + process.pid});
await once(server, 'listening');
async function time(name, fn) {
  const samples = [];
  for (let i = 0; i < 35; i++) {
    const start = performance.now();
    await fn();
    if (i >= 5) {
      samples.push(performance.now() - start);
    }
  }
  samples.sort((a, b) => a - b);
  console.log(name, ((samples[14] + samples[15]) / 2).toFixed(3), samples[28].toFixed(3));
}
try {
  console.log('views', tree.all.length, 'bytes', dump.length);
  console.log('operation median_ms p95_ms');
  let same = 0;
  await time('live', async () => {
    if (dump.equals(await request(path, 'dump-views'))) {
      same++;
    }
  });
  console.log('identical', same, 'of 35');
  const info = JSON.parse((await request(path, 'windows')).toString());
  const active = info.windows.find((w) => w.id === info.focusedWindow);
  console.log('window', active?.title, tree.packageName, tree.activity);
  await time('windows', async () => JSON.parse((await request(path, 'windows')).toString()));
  await time('ping', () => request(path, 'ping'));
  await time('replay', () => request(server.address(), 'dump-views'));
  await time('parse', () => JSON.parse(dump.toString()));
  await time('snapshot', () => snapshot(parsed));
} finally {
  server.close();
}
