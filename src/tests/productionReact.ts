/**
 * Runs the tests on React's production build, the one the extension ships. The development build
 * spends about a third of the UI tests' CPU time on warnings that no test reads. To see those
 * warnings, run `NODE_ENV=development bun test`.
 *
 * React leaves `act` out of its production build and Testing Library needs it, so this adds one.
 * React hands its work to `queueMicrotask` and `setImmediate`, and uncaught errors to `reportError`.
 * As in React's own `act`, that work is done and those errors are thrown by the time `act` returns.
 */
import { createRequire } from "node:module";

if (process.env.NODE_ENV === "test") process.env.NODE_ENV = "production";

type Task = () => void;

const pendingTasks = new Set<Task>();
let actErrors: unknown[] | undefined;

/** Runs each task on schedule, unless `act` has already run it. */
function trackTasks(schedule: (task: Task) => unknown) {
    return (task: Task) => {
        const run = () => {
            if (pendingTasks.delete(run)) task();
        };
        pendingTasks.add(run);
        schedule(run);
    };
}

function runPendingTasks() {
    for (const run of pendingTasks) run();
}

function isThenable<T>(value: T | PromiseLike<T>): value is PromiseLike<T> {
    return typeof value === "object" && value !== null && "then" in value;
}

/** Runs `run` and throws the first uncaught React error it caused. */
function collectErrors<T>(run: () => T): T {
    const outerErrors = actErrors;
    const errors: unknown[] = [];
    const stop = () => {
        actErrors = outerErrors;
    };
    const throwFirstError = () => {
        if (errors.length > 0) throw errors[0];
    };
    let result: T;
    actErrors = errors;
    try {
        result = run();
    } catch (err) {
        stop();
        throw err;
    }
    if (isThenable(result)) {
        // Updates can also fail while an async callback is waiting for something.
        return Promise.resolve(result)
            .finally(stop)
            .then((value) => {
                throwFirstError();
                return value;
            }) as T;
    }
    stop();
    throwFirstError();
    return result;
}

async function runTasksUntilIdle() {
    do {
        runPendingTasks();
        await new Promise<void>((resolve) => setImmediate(resolve));
    } while (pendingTasks.size > 0);
}

function act<T>(callback: () => T | PromiseLike<T>): PromiseLike<T> {
    const result = collectErrors(() => {
        const returned = callback();
        if (!isThenable(returned)) {
            runPendingTasks();
            return returned;
        }
        return (async () => {
            const value = await returned;
            await runTasksUntilIdle();
            return value;
        })();
    });
    if (isThenable(result)) return result;
    return {
        // eslint-disable-next-line unicorn/no-thenable -- React's `act` returns a thenable too
        then: (onResolve, onReject) =>
            collectErrors(runTasksUntilIdle)
                .then(() => result)
                .then(onResolve, onReject),
    };
}

// `require`, because React has to load while these three are replaced, and because Testing Library
// reads `act` from React's CommonJS exports.
const require = createRequire(import.meta.url);
const original = {
    queueMicrotask: globalThis.queueMicrotask,
    setImmediate: globalThis.setImmediate,
    reportError: globalThis.reportError,
};
Object.assign(globalThis, {
    queueMicrotask: trackTasks(original.queueMicrotask),
    setImmediate: trackTasks(original.setImmediate),
    reportError: (error: unknown) => {
        if (actErrors) actErrors.push(error);
        else original.reportError.call(globalThis, error);
    },
});
const React = require("react") as { act?: typeof act };
React.act ??= act;
void require("@testing-library/react/pure"); // Loads `react-dom/client`.
Object.assign(globalThis, original);
