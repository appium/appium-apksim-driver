import {Worker} from 'node:worker_threads';

import {errors} from 'appium/driver.js';

import {CROP_PNG_OPTIONS, NATIVE_CONTEXT, PNG_END, PNG_HEADER} from '../constants.js';
import type {DeviceDriver} from '../device.js';
import type {elementRect} from '../elements.js';
import type {DriverBase} from './types.js';

type Host = Pick<DeviceDriver, 'context' | 'command'> & {
  deleteSession(id?: string): Promise<void>;
  getElementRect(id: string): Promise<ReturnType<typeof elementRect>>;
};

// Acquire a slot before requesting the frame so queued calls hold neither
// PNG buffers nor workers. Keep at most two active captures per driver.
class CropSlot {
  closed = false;
  worker?: Worker;
  timer?: NodeJS.Timeout;
}

class CropPool {
  readonly slots = [new CropSlot(), new CropSlot()];
  readonly free = [...this.slots];
  readonly waiting: Array<PromiseWithResolvers<CropSlot>> = [];

  waitForSlot() {
    const pending = Promise.withResolvers<CropSlot>();
    this.waiting.push(pending);
    return pending.promise;
  }

  close() {
    for (const slot of this.slots) {
      slot.closed = true;
      clearTimeout(slot.timer);
      void slot.worker?.terminate();
    }
    for (const pending of this.waiting.splice(0)) {
      pending.reject(new errors.NoSuchDriverError());
    }
  }
}
const pools = new WeakMap<Host, CropPool>();

async function capture(driver: Host, id: string, slot: CropSlot) {
  if (driver.context !== NATIVE_CONTEXT) {
    throw new errors.NotImplementedError();
  }
  const {x: left, y: top, width, height} = await driver.getElementRect(id);
  if (slot.closed) {
    throw new errors.NoSuchDriverError();
  }
  const frame = await driver.command('screenshot');
  if (slot.closed) {
    throw new errors.NoSuchDriverError();
  }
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

  clearTimeout(slot.timer);
  const worker = (slot.worker ??= new Worker(new URL('./crop.js', import.meta.url)));
  worker.ref();
  try {
    const result = await new Promise<string | null>((resolve, reject) => {
      const exited = () => reject(new errors.UnableToCaptureScreen('Screenshot worker exited before returning a crop'));
      worker.once('exit', exited);
      worker.once('error', reject);
      worker.once('message', (value: string | null) => {
        worker.off('exit', exited);
        worker.off('error', reject);
        resolve(value);
      });
      worker.postMessage({frame, left, top, width, height, options: CROP_PNG_OPTIONS});
    });
    worker.unref();
    slot.timer = setTimeout(() => {
      slot.worker = undefined;
      void worker.terminate();
    }, 5000).unref();
    return result;
  } catch (err) {
    slot.worker = undefined;
    void worker.terminate();
    throw err;
  }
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
      let pool = pools.get(this);
      if (!pool) {
        pool = new CropPool();
        pools.set(this, pool);
      }
      const {free, waiting} = pool;
      const slot = free.pop() ?? (await pool.waitForSlot());
      if (slot.closed) {
        throw new errors.NoSuchDriverError();
      }
      try {
        const result = await capture(this, id, slot);
        if (result === null) {
          throw new errors.UnableToCaptureScreen('Element bounds exceed the current screenshot');
        }
        return result;
      } finally {
        const next = waiting.shift();
        if (next) {
          next.resolve(slot);
        } else {
          free.push(slot);
        }
      }
    }
  };
}
