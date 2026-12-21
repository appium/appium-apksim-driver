import {Worker} from 'node:worker_threads';

import {errors} from 'appium/driver.js';

import {CROP_PNG_OPTIONS, NATIVE_CONTEXT, PNG_END, PNG_HEADER} from '../constants.js';
import type {DeviceDriver} from '../device.js';
import type {elementRect} from '../elements.js';
import type {DriverBase} from './types.js';

type Host = Pick<DeviceDriver, 'context' | 'command'> & {
  getElementRect(id: string): Promise<ReturnType<typeof elementRect>>;
};

/** Capture the full display or crop the current native element. */
export function withScreenshotCommands<T extends DriverBase<Host>>(Base: T) {
  return class extends Base {
    async getScreenshot() {
      return (await this.command('screenshot')).toString('base64');
    }

    async getElementScreenshot(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        throw new errors.NotImplementedError();
      }
      const {x: left, y: top, width, height} = await this.getElementRect(id);
      const frame = await this.command('screenshot');
      // Read the captured frame's IHDR dimensions. The display can resize after getElementRect.
      if (
        left === 0 &&
        top === 0 &&
        frame.subarray(0, PNG_HEADER.length).equals(PNG_HEADER) &&
        frame.subarray(-PNG_END.length).equals(PNG_END) &&
        frame.readUInt32BE(16) === width &&
        frame.readUInt32BE(20) === height
      ) {
        return frame.toString('base64');
      }
      // Decode and encode away from the event loop shared by other sessions.
      const worker = new Worker(new URL('./crop.js', import.meta.url), {
        workerData: {frame, left, top, width, height, options: CROP_PNG_OPTIONS},
      });
      return new Promise<string>((resolve, reject) => {
        worker.once('message', (result: string | null) => {
          if (result === null) {
            reject(new errors.UnableToCaptureScreen('Element bounds exceed the current screenshot'));
          } else {
            resolve(result);
          }
        });
        worker.once('error', reject);
        worker.once('exit', () =>
          reject(new errors.UnableToCaptureScreen('Screenshot worker exited before returning a crop')),
        );
      });
    }
  };
}
