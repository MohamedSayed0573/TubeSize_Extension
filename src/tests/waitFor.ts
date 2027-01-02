import { configure, waitFor as domWaitFor, type waitForOptions } from "@testing-library/dom";

export const DEFAULT_WAIT_FOR_INTERVAL_MS = 1;

// Testing Library prints the whole DOM into every "unable to find" error. `waitFor` and `findBy*`
// throw one per failed poll and only ever show the last, so print it when something reads it.
configure(({ getElementError }) => ({
    getElementError(message, container) {
        const error = new Error();
        error.name = "TestingLibraryElementError";
        Object.defineProperty(error, "message", {
            configurable: true,
            get: () => getElementError(message, container).message,
        });
        return error;
    },
}));

// eslint-disable-next-line no-restricted-syntax -- wraps @testing-library/dom waitFor with a shorter default polling interval
export function waitFor<T>(callback: () => Promise<T> | T, options?: waitForOptions): Promise<T> {
    return domWaitFor(callback, { interval: DEFAULT_WAIT_FOR_INTERVAL_MS, ...options });
}
