import type {webCommands} from '../webview.js';

/** Preserve the constructor signature of the driver supplied to each mixin. */
export type DriverBase<T> = new (...args: any[]) => T;

/** Shared context routing for element and text commands. */
export interface ElementHost {
  context: string;
  webElement<K extends keyof typeof webCommands>(
    command: K,
    id: string,
    arg?: unknown,
  ): Promise<ReturnType<(typeof webCommands)[K]>>;
}
