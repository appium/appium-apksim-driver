/** Keep PNG processing off the Appium event loop. */
import {parentPort} from 'node:worker_threads';

import {PNG} from 'pngjs';

parentPort?.on('message', ({frame, left, top, width, height, options}) => {
  const image = PNG.sync.read(Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  if (left < 0 || top < 0 || left + width > image.width || top + height > image.height) {
    parentPort?.postMessage(null);
  } else {
    const crop = new PNG({width, height});
    PNG.bitblt(image, crop, left, top, width, height, 0, 0);
    parentPort?.postMessage(PNG.sync.write(crop, options).toString('base64'));
  }
});
