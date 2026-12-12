import { waitFor as domWaitFor, type waitForOptions } from "@testing-library/dom";

export const DEFAULT_WAIT_FOR_INTERVAL_MS = 1;
// Isolated runs are slower; 1s is tight enough to flake on loaded CI workers.
export const DEFAULT_WAIT_FOR_TIMEOUT_MS = 3_000;

// eslint-disable-next-line no-restricted-syntax -- wraps @testing-library/dom waitFor with a shorter default polling interval
export function waitFor<T>(callback: () => Promise<T> | T, options?: waitForOptions): Promise<T> {
    return domWaitFor(callback, {
        interval: DEFAULT_WAIT_FOR_INTERVAL_MS,
        timeout: DEFAULT_WAIT_FOR_TIMEOUT_MS,
        ...options,
    });
}
