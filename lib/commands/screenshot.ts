import {errors} from 'appium/driver.js';
import {PNG} from 'pngjs';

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
      const image = PNG.sync.read(frame);
      if (left < 0 || top < 0 || left + width > image.width || top + height > image.height) {
        throw new errors.UnableToCaptureScreen('Element bounds exceed the current screenshot');
      }
      const crop = new PNG({width, height});
      PNG.bitblt(image, crop, left, top, width, height, 0, 0);
      return PNG.sync.write(crop, {...CROP_PNG_OPTIONS}).toString('base64');
    }
  };
}
