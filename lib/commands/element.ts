import {errors} from 'appium/driver.js';

import {NATIVE_CONTEXT} from '../constants.js';
import {elementRect} from '../elements.js';
import {attribute, type Item} from '../source.js';
import type {DriverBase, ElementHost} from './types.js';

interface Host extends ElementHost {
  current(id: string): Promise<Item>;
}

/** Read element attributes, state and geometry in the active context. */
export function withElementCommands<T extends DriverBase<Host>>(Base: T) {
  return class extends Base {
    async getName(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.webElement('getName', id);
      }
      return (await this.current(id)).cls;
    }

    async getText(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.webElement('getText', id);
      }
      return attribute(await this.current(id), 'text');
    }

    async getAttribute(name: string, id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.webElement('getAttribute', id, name);
      }
      return attribute(await this.current(id), name);
    }

    async elementDisplayed(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.webElement('elementDisplayed', id);
      }
      try {
        await this.current(id);
        return true;
      } catch (err) {
        if (err instanceof errors.StaleElementReferenceError) {
          return false;
        }
        throw err;
      }
    }

    async elementSelected(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.webElement('elementSelected', id);
      }
      return !!(await this.current(id)).view.selected;
    }

    async elementEnabled(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.webElement('elementEnabled', id);
      }
      return !!(await this.current(id)).view.enabled;
    }

    async getElementRect(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.webElement('getElementRect', id);
      }
      return elementRect(await this.current(id));
    }
  };
}
