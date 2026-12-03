import { type Mock, spyOn } from "bun:test";

type FetchStubHandler = (input: string | URL, init?: RequestInit) => Response | Promise<Response>;

interface FastTimeoutsOptions {
    /** Replacement delay in ms for fast-forwarded timers (default: 0). */
    delayMs?: number;
    /** Minimum requested delay in ms to fast-forward (default: 100). Shorter real timers run unmodified. */
    minMs?: number;
    /** Maximum requested delay in ms to fast-forward (default: 8000). Longer deadlines (e.g. 10s fetchBoundedText) run unmodified. */
    maxMs?: number;
}

interface FastTimeoutsHandle {
    readonly delays: number[];
    restore: () => void;
}

let activeFetchSpy: Mock<typeof fetch> | undefined;
let activeTimeoutSpy: Mock<typeof setTimeout> | undefined;

export function stubFetch(handler: FetchStubHandler): Mock<typeof fetch> {
    activeFetchSpy?.mockRestore();
    const { preconnect } = globalThis.fetch;
    const mockFetch: typeof fetch = Object.assign(
        async (input: string | URL | Request, init?: RequestInit) => {
            const target = input instanceof Request ? input.url : input;
            return await handler(target, init);
        },
        { preconnect },
    );
    activeFetchSpy = spyOn(globalThis, "fetch").mockImplementation(mockFetch);
    return activeFetchSpy;
}

export function stubFetchSequence(responses: ReadonlyArray<Response | Error>): Mock<typeof fetch> {
    const queue = [...responses];
    return stubFetch(() => {
        const next = queue.shift();
        if (next instanceof Error) throw next;
        if (!next) throw new Error("Unexpected fetch call");
        return next;
    });
}

export function stubFastTimeouts(options: FastTimeoutsOptions = {}): FastTimeoutsHandle {
    activeTimeoutSpy?.mockRestore();
    const { delayMs = 0, minMs = 100, maxMs = 8_000 } = options;
    const delays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;

    const mockSetTimeout = ((
        callback: (...args: unknown[]) => void,
        ms?: number,
        ...args: unknown[]
    ) => {
        const requestedMs = typeof ms === "number" ? ms : 0;
        if (requestedMs >= minMs && requestedMs <= maxMs) {
            delays.push(requestedMs);
            return originalSetTimeout(callback, delayMs, ...args);
        }
        return originalSetTimeout(callback, ms, ...args);
    }) as unknown as typeof setTimeout;

    const spy = spyOn(globalThis, "setTimeout").mockImplementation(mockSetTimeout);
    activeTimeoutSpy = spy;

    return {
        delays,
        restore: () => {
            if (activeTimeoutSpy === spy) {
                activeTimeoutSpy = undefined;
            }
            spy.mockRestore();
        },
    };
}

export function restoreFetchStubs(): void {
    activeFetchSpy?.mockRestore();
    activeFetchSpy = undefined;
    activeTimeoutSpy?.mockRestore();
    activeTimeoutSpy = undefined;
}
