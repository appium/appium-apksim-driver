import * as api from 'appium/driver.js';
const {BaseDriver, WebDriverProxy} = api;
// Only translate the Appium routes used by this experiment. The on-device
// UiAutomator2 Server performs all lookups, gestures and screenshots.
export class RunnerDriver extends BaseDriver {
  locatorStrategies = ['id', 'class name', 'accessibility id', 'xpath'];
  desiredCapConstraints = {comparisonSlot: {isNumber: true}};

  async createSession(...args) {
    const session = await super.createSession(...args);
    try {
      const slot = this.opts.comparisonSlot;
      const port = slot === undefined ? 6790 : 16790 + slot;
      if (slot !== undefined && (!Number.isInteger(slot) || slot < 0 || slot > 3)) {
        throw new api.errors.InvalidArgumentError('Invalid comparison slot');
      }
      this.proxy = new WebDriverProxy({server: '127.0.0.1', port, base: '', timeout: 15000});
      await this.proxy.command('/session', 'POST', {
        capabilities: {
          firstMatch: [{}],
          alwaysMatch: {
            platformName: 'Android',
            automationName: 'UiAutomator2',
          },
        },
      });
      return session;
    } catch (err) {
      await super.deleteSession(session[0]);
      throw err;
    }
  }

  async deleteSession(id) {
    try {
      await this.proxy.command('/session/' + this.proxy.sessionId, 'DELETE');
    } finally {
      await super.deleteSession(id);
    }
  }

  findElOrEls(strategy, selector, multiple, context = '') {
    return this.proxy.command(multiple ? '/elements' : '/element', 'POST', {strategy, selector, multiple, context});
  }

  getAttribute(name, id) {
    return this.proxy.command('/element/' + encodeURIComponent(id) + '/attribute/' + encodeURIComponent(name), 'GET');
  }
  async elementDisplayed(id) {
    return String(await this.getAttribute('displayed', id)) === 'true';
  }
  async elementEnabled(id) {
    return String(await this.getAttribute('enabled', id)) === 'true';
  }
  async elementSelected(id) {
    return String(await this.getAttribute('selected', id)) === 'true';
  }
  getElementScreenshot(id) {
    return this.proxy.command('/element/' + encodeURIComponent(id) + '/screenshot', 'GET');
  }
  getElementRect(id) {
    return this.proxy.command('/element/' + encodeURIComponent(id) + '/rect', 'GET');
  }
  updateSettings(settings) {
    return this.proxy.command('/appium/settings', 'POST', {settings});
  }
  getSettings() {
    return this.proxy.command('/appium/settings', 'GET');
  }
  setValue(text, elementId) {
    return this.proxy.command('/element/' + elementId + '/value', 'POST', {text, elementId, replace: false});
  }
  clear(id) {
    return this.proxy.command('/element/' + id + '/clear', 'POST', {elementId: id});
  }
  performActions(actions) {
    return this.proxy.command('/actions', 'POST', {actions});
  }
  getPageSource() {
    return this.proxy.command('/source', 'GET');
  }
  getScreenshot() {
    return this.proxy.command('/screenshot', 'GET');
  }
  getText(id) {
    return this.proxy.command('/element/' + encodeURIComponent(id) + '/text', 'GET');
  }
  click(id) {
    return this.proxy.command('/element/' + encodeURIComponent(id) + '/click', 'POST', {element: id});
  }
}
