import {waitForCondition} from 'asyncbox';

/** Reuse a negative readiness result only within one window wait. */
export function windowProbe(read: () => Promise<Buffer | null>, ready: (dump: Buffer) => boolean, waitMs: number) {
  const deadline = performance.now() + waitMs;
  let previous: Buffer | undefined;
  let repeats = 0;
  let skip = false;
  return async () => {
    // Keep the first ten probes at full speed. Always check again at expiry.
    if (skip && performance.now() < deadline) {
      skip = false;
      return false;
    }
    const dump = await read();
    if (dump && previous?.equals(dump)) {
      skip = ++repeats >= 9;
      return false;
    }
    previous = dump ?? undefined;
    repeats = 0;
    return dump !== null && ready(dump);
  };
}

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
