import {waitForCondition} from 'asyncbox';

/** Reuse a negative readiness result only within one window wait. */
export function windowProbe(read: () => Promise<Buffer | null>, ready: (dump: Buffer) => boolean) {
  let previous: Buffer | undefined;
  return async () => {
    const dump = await read();
    if (!dump || previous?.equals(dump)) {
      return false;
    }
    previous = dump;
    return ready(dump);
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
