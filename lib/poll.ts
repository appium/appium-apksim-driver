import {waitForCondition} from 'asyncbox';

/** Return undefined on expiry. Preserve errors raised by the operation itself. */
export async function poll<T>(check: () => Promise<T>, waitMs: number, intervalMs: number) {
  if (waitMs === 0) {
    return (await check()) || undefined;
  }
  const expired = new Error('Polling expired');
  try {
    return await waitForCondition(check, {waitMs, intervalMs, error: expired});
  } catch (err) {
    if (err !== expired) {
      throw err;
    }
    return undefined;
  }
}
