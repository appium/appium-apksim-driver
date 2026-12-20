// Decode the whole clip. A valid MP4 header alone can hide a frozen screen.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

const frames = execFileSync(
  'ffmpeg',
  [
    '-v',
    'error',
    '-xerror',
    '-i',
    process.argv[2],
    '-vf',
    'fps=2,scale=270:600',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    'pipe:1',
  ],
  {maxBuffer: 16 * 1024 * 1024},
);
const stride = 270 * 600;
assert(frames.length >= stride * 4, 'Expected at least two seconds of video');
let changed = 0;
for (let offset = stride; offset < frames.length; offset += stride) {
  let count = 0;
  // Exclude the system bars so a clock update cannot pass this check.
  for (let i = 270 * 30; i < 270 * 560; i++) {
    if (Math.abs(frames[i] - frames[offset + i]) > 40) {
      count++;
    }
  }
  changed = Math.max(changed, count);
}
assert(changed > 10, 'No visible change in the app');
console.log('PASS recording decoded, %d samples, %d changed pixels', frames.length / stride, changed);
