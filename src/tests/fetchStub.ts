import { type Mock, spyOn } from "bun:test";

type FetchStubHandler = (input: string | URL, init?: RequestInit) => Response | Promise<Response>;

let activeFetchSpy: Mock<typeof fetch> | undefined;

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

export function restoreFetchStubs(): void {
    activeFetchSpy?.mockRestore();
    activeFetchSpy = undefined;
}
