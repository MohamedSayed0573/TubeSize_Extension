import { registerGlobalAfterEach } from "./setup";

const SPEED = 50;
// `waitFor` gives up after 1 s, and that has to stay a full second.
const LONGEST_DELAY_MS = 999;

const original = { setTimeout: globalThis.setTimeout, setInterval: globalThis.setInterval };

function speedUp<Handle>(schedule: (handler: () => void, delay: number) => Handle) {
    return (handler: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) =>
        schedule(() => handler(...args), delay > LONGEST_DELAY_MS ? delay : delay / SPEED);
}

/**
 * Makes polls and delays shorter than a second fire 50 times sooner for the rest of the test.
 * Unlike fake timers, they still run on their own.
 */
export function speedUpTimers() {
    Object.assign(globalThis, {
        setTimeout: speedUp(original.setTimeout),
        setInterval: speedUp(original.setInterval),
    });
}

registerGlobalAfterEach(() => {
    Object.assign(globalThis, original);
});
