import {errors} from 'appium/driver.js';

import {textCommands} from '../actions.js';
import {NATIVE_CONTEXT} from '../constants.js';
import type {View} from '../source.js';
import type {DriverBase, ElementHost} from './types.js';

interface Host extends ElementHost {
  command(line: string): Promise<Buffer>;
  focusEditor(id: string): Promise<View>;
}

/** Send text and clear fields through the native editor or WebView. */
export function withInputCommands<T extends DriverBase<Host>>(Base: T) {
  return class extends Base {
    async setValue(text: string | string[] | null, id: string) {
      const value = Array.isArray(text) ? text.join('') : text;
      if (this.context !== NATIVE_CONTEXT) {
        if (value && /[\uE000-\uE05D]/u.test(value)) {
          throw new errors.UnsupportedOperationError('WebView send keys supports literal text only');
        }
        if (!(await this.webElement('value', id, value))) {
          throw new errors.ElementNotInteractableError();
        }
        return;
      }
      const commands = textCommands(value ?? '');
      await this.focusEditor(id);
      for (const command of commands) {
        await this.command(command);
      }
    }

    async clear(id: string) {
      if (this.context !== NATIVE_CONTEXT) {
        return this.setValue(null, id);
      }
      const editor = await this.focusEditor(id);
      const length = editor.text?.length ?? 0;
      if (length) {
        await this.command('input delete ' + length + ' ' + length);
      }
    }
  };
}
