import {errors} from 'appium/driver.js';

import {NATIVE_CONTEXT, NATIVE_STRATEGIES, WEBVIEW_PREFIX} from '../constants.js';
import type {DeviceDriver} from '../device.js';
import {webStrategies} from '../webview.js';
import type {DriverBase} from './types.js';

type Host = Pick<DeviceDriver, 'context' | 'opts' | 'locatorStrategies' | 'getCurrentPackage'> & {
  bridge?: {connected: boolean};
};

/** Expose available contexts and switch locator strategies with the active context. */
export function withContextCommands<T extends DriverBase<Host>>(Base: T) {
  return class extends Base {
    async getContexts() {
      if (this.opts.apksimWebViewRunner) {
        return this.bridge?.connected ? [this.context] : [];
      }
      const names = [NATIVE_CONTEXT];
      if (this.bridge?.connected) {
        names.push(WEBVIEW_PREFIX + (await this.getCurrentPackage()));
      }
      return names;
    }

    async getCurrentContext() {
      return this.context;
    }

    async setContext(name: string | null) {
      name ??= NATIVE_CONTEXT;
      if (name === NATIVE_CONTEXT) {
        if (this.opts.apksimWebViewRunner) {
          throw new errors.NoSuchContextError();
        }
      } else if (!(await this.getContexts()).includes(name)) {
        throw new errors.NoSuchContextError();
      }
      this.context = name;
      this.locatorStrategies = name === NATIVE_CONTEXT ? NATIVE_STRATEGIES : webStrategies;
    }
  };
}
