export {ELEMENT_KEY as key} from '../lib/constants.ts';

export function createRequest(base, timeout) {
  return async (path, body, method = body ? 'POST' : 'GET') => {
    const response = await fetch(base + path, {
      method,
      headers: {'content-type': 'application/json'},
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
    const {value} = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(value?.message ?? response.statusText), {code: value?.error});
    }
    return value;
  };
}

export const request = createRequest(process.env.APPIUM_URL ?? 'http://127.0.0.1:4723', 150000);

export function mobile(cmd, name, options = {}) {
  return cmd('/execute/sync', {script: 'mobile: ' + name, args: [options]});
}
