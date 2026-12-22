import {errors} from 'appium/driver.js';
import sharp from 'sharp';

import {NATIVE_CONTEXT, PNG_END, PNG_HEADER} from '../constants.js';
import type {DeviceDriver} from '../device.js';
import type {elementRect} from '../elements.js';
import type {DriverBase} from './types.js';

type Host = Pick<DeviceDriver, 'context' | 'command'> & {
  deleteSession(id?: string): Promise<void>;
  getElementRect(id: string): Promise<ReturnType<typeof elementRect>>;
};

// Acquire a slot before requesting the frame so queued calls hold neither
// PNG buffers nor native decoders. Keep at most two active captures per driver.
class CropPool {
  private available = 2;
  private readonly waiting: Array<PromiseWithResolvers<void>> = [];
  private closed = false;

  async capture(driver: Host, id: string) {
    if (this.available) {
      this.available--;
    } else {
      const pending = Promise.withResolvers<void>();
      this.waiting.push(pending);
      await pending.promise;
    }
    try {
      this.checkOpen();
      const rect = await driver.getElementRect(id);
      this.checkOpen();
      const frame = await driver.command('screenshot');
      this.checkOpen();
      const png = await crop(frame, rect);
      this.checkOpen();
      return png.toString('base64');
    } finally {
      const next = this.waiting.shift();
      if (next) {
        next.resolve();
      } else {
        this.available++;
      }
    }
  }

  close() {
    this.closed = true;
    for (const pending of this.waiting.splice(0)) {
      pending.reject(new errors.NoSuchDriverError());
    }
  }

  private checkOpen() {
    if (this.closed) {
      throw new errors.NoSuchDriverError();
    }
  }
}

const pools = new WeakMap<Host, CropPool>();

async function crop(frame: Buffer, {x: left, y: top, width, height}: ReturnType<typeof elementRect>) {
  // The display can resize after getElementRect. Validate the captured frame.
  if (
    frame.length < 45 ||
    !frame.subarray(0, PNG_HEADER.length).equals(PNG_HEADER) ||
    !frame.subarray(-PNG_END.length).equals(PNG_END)
  ) {
    throw new errors.UnableToCaptureScreen('Incomplete PNG screenshot');
  }
  const w = frame.readUInt32BE(16);
  const h = frame.readUInt32BE(20);
  if (left === 0 && top === 0 && width === w && height === h) {
    return frame;
  }
  if (left < 0 || top < 0 || left + width > w || top + height > h) {
    throw new errors.UnableToCaptureScreen('Element bounds exceed the current screenshot');
  }
  // libvips performs the decode, crop and encode on the native thread pool.
  return sharp(frame, {ignoreIcc: true, failOn: 'warning'}).extract({left, top, width, height}).png().toBuffer();
}

/** Capture the full display or crop the current native element. */
export function withScreenshotCommands<T extends DriverBase<Host>>(Base: T) {
  return class extends Base {
    override async deleteSession(id?: string) {
      pools.get(this)?.close();
      pools.delete(this);
      await super.deleteSession(id);
    }

    async getScreenshot() {
      return (await this.command('screenshot')).toString('base64');
    }

    async getElementScreenshot(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        throw new errors.NotImplementedError();
      }
      let pool = pools.get(this);
      if (!pool) {
        pool = new CropPool();
        pools.set(this, pool);
      }
      return pool.capture(this, id);
    }
  };
}
