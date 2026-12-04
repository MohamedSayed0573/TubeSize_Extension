import { beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import CONFIG from "@lib/constants";
import { isValidDateKey, toDateKey } from "@lib/dateUtils";
import { fetchAndRetry } from "@lib/utils";

import { stubFetch } from "../fetchStub";

function fakeAbortSignalTimeout(ms: number): AbortSignal {
    const controller = new AbortController();
    setTimeout(
        () => controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
        ms,
    );
    return controller.signal;
}

function getRetryDelays(attemptTimestamps: readonly number[]): number[] {
    return attemptTimestamps
        .slice(1)
        .map((timestamp, index) => timestamp - attemptTimestamps[index]!);
}

describe("fetchAndRetry", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    test("should fail after exhausting all retries", async () => {
        const attemptTimestamps: number[] = [];
        const fetchSpy = stubFetch(() => {
            attemptTimestamps.push(Date.now());
            return Promise.reject(new Error("failed"));
        });

        const promise = fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        await jest.runAllTimersAsync();
        const result = await promise;

        expect(result).toEqual({
            success: false,
            kind: "network",
            error: new Error("failed"),
        });
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000, 4000]);
    });

    test("should succeed after 3 failed attempts", async () => {
        const response = new Response("ok", { status: 200 });
        const attemptTimestamps: number[] = [];
        const sequence = [
            new Error("failed 1"),
            new Error("failed 2"),
            new Error("failed 3"),
            response,
        ];
        const fetchSpy = stubFetch(() => {
            attemptTimestamps.push(Date.now());
            const next = sequence.shift();
            if (next instanceof Error) throw next;
            return next!;
        });

        const promise = fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        await jest.runAllTimersAsync();
        const result = await promise;

        expect(result).toEqual({
            success: true,
            response,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000, 4000]);
    });

    test("should not retry on client errors 4xx", async () => {
        const fetchSpy = stubFetch(() => new Response("Bad Request", { status: 400 }));

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        expect(result).toEqual({
            success: false,
            kind: "http",
            status: 400,
            error: new Error("Client Error: 400, won't retry"),
        });

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test("preserves HTTP status on 429 rate-limit and exhausted 5xx responses", async () => {
        stubFetch(() => new Response("Too Many Requests", { status: 429 }));
        const rateLimitResult = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        expect(rateLimitResult).toEqual({
            success: false,
            kind: "http",
            status: 429,
            error: new Error("Client Error: 429, won't retry"),
        });

        stubFetch(() => new Response("Service Unavailable", { status: 503 }));
        const serverErrorPromise = fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            2,
        );
        await jest.runAllTimersAsync();
        const serverErrorResult = await serverErrorPromise;
        expect(serverErrorResult).toEqual({
            success: false,
            kind: "http",
            status: 503,
            error: new Error("Server Error: 503"),
        });
    });

    test("should retry on server errors 5xx", async () => {
        const okResponse = new Response("ok", { status: 200 });
        const attemptTimestamps: number[] = [];
        const sequence = [new Response("Server Error", { status: 500 }), okResponse];
        stubFetch(() => {
            attemptTimestamps.push(Date.now());
            return sequence.shift()!;
        });

        const promise = fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        await jest.runAllTimersAsync();
        const result = await promise;

        expect(result).toEqual({
            success: true,
            response: okResponse,
        });
        expect(getRetryDelays(attemptTimestamps)).toEqual([1000]);
    });

    test("should not retry when the request is aborted", async () => {
        const abortError = new DOMException("Aborted", "AbortError");
        const fetchSpy = stubFetch(() => Promise.reject(abortError));

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        expect(result).toEqual({
            success: false,
            kind: "aborted",
            error: new Error("Request aborted"),
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test("should not retry or sleep when AbortSignal.timeout() fires", async () => {
        const fetchSpy = stubFetch(
            (_input, init) =>
                new Promise<Response>((_resolve, reject) => {
                    const signal = init?.signal;
                    if (!signal) return;
                    const rejectOnAbort = () => reject(signal.reason);
                    if (signal.aborted) {
                        rejectOnAbort();
                        return;
                    }
                    signal.addEventListener("abort", rejectOnAbort, { once: true });
                }),
        );

        const timeoutSpy = spyOn(AbortSignal, "timeout").mockImplementation(fakeAbortSignalTimeout);
        try {
            const promise = fetchAndRetry(
                "https://www.youtube.com/watch?v=yaodD79Q4iE",
                { signal: AbortSignal.timeout(15) },
                CONFIG.DEFAULT_MAX_RETRIES,
            );
            await jest.advanceTimersByTimeAsync(15);
            const result = await promise;

            expect(result).toEqual({
                success: false,
                kind: "timeout",
                error: new Error("Request timed out"),
            });
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            timeoutSpy.mockRestore();
        }
    });

    test("should not retry when options.signal is aborted with a custom reason", async () => {
        const controller = new AbortController();
        const fetchSpy = stubFetch(async () => {
            controller.abort(new Error("cancelled by caller"));
            throw new Error("cancelled by caller");
        });

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            { signal: controller.signal },
            CONFIG.DEFAULT_MAX_RETRIES,
        );

        expect(result).toEqual({
            success: false,
            kind: "aborted",
            error: new Error("Request aborted"),
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test("attaches a default timeout AbortSignal with CONFIG.FETCH_HTML_TIMEOUT when caller omits options.signal", async () => {
        const timeoutSpy = spyOn(AbortSignal, "timeout");
        const seenSignals: Array<AbortSignal | null | undefined> = [];
        stubFetch((_input, init) => {
            seenSignals.push(init?.signal);
            return new Response("ok", { status: 200 });
        });

        try {
            const result = await fetchAndRetry("https://gql.twitch.tv/gql", { method: "POST" }, 0);

            expect(result.success).toBe(true);
            expect(timeoutSpy).toHaveBeenCalledWith(CONFIG.FETCH_HTML_TIMEOUT);
            expect(seenSignals).toHaveLength(1);
            expect(seenSignals[0]).toBeInstanceOf(AbortSignal);
        } finally {
            timeoutSpy.mockRestore();
        }
    });

    test("creates a fresh default timeout signal per retry attempt so retries after backoff do not expire early", async () => {
        // Shorter than the 1000ms first backoff so a single pre-loop signal would already be aborted on retry.
        const timeoutSpy = spyOn(AbortSignal, "timeout").mockImplementation(() =>
            fakeAbortSignalTimeout(500),
        );
        const attemptTimestamps: number[] = [];
        const seenSignals: Array<AbortSignal | null | undefined> = [];
        const sequence = [
            new Response("Server Error", { status: 503 }),
            new Response("Server Error", { status: 503 }),
            new Response("ok", { status: 200 }),
        ];

        stubFetch(async (_input, init) => {
            attemptTimestamps.push(Date.now());
            const signal = init?.signal;
            seenSignals.push(signal);
            if (signal?.aborted) {
                throw signal.reason;
            }
            return sequence.shift()!;
        });

        try {
            const promise = fetchAndRetry("https://www.youtube.com/watch?v=yaodD79Q4iE", {}, 2);
            await jest.advanceTimersByTimeAsync(1000);
            await jest.advanceTimersByTimeAsync(2000);
            const result = await promise;

            expect(result.success).toBe(true);
            expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000]);
            expect(timeoutSpy).toHaveBeenCalledTimes(3);
            expect(seenSignals).toHaveLength(3);
            expect(new Set(seenSignals).size).toBe(3);
            expect(seenSignals[0]?.aborted).toBe(true);
            expect(seenSignals[2]?.aborted).toBe(false);
        } finally {
            timeoutSpy.mockRestore();
        }
    });

    test("times out through the default-signal path when a request hangs past its deadline", async () => {
        const timeoutSpy = spyOn(AbortSignal, "timeout").mockImplementation(fakeAbortSignalTimeout);
        const fetchSpy = stubFetch(
            (_input, init) =>
                new Promise<Response>((_resolve, reject) => {
                    const signal = init?.signal;
                    if (!signal) return;
                    const rejectOnAbort = () => reject(signal.reason);
                    if (signal.aborted) {
                        rejectOnAbort();
                        return;
                    }
                    signal.addEventListener("abort", rejectOnAbort, { once: true });
                }),
        );

        try {
            const promise = fetchAndRetry(
                "https://gql.twitch.tv/gql",
                { method: "POST" },
                CONFIG.DEFAULT_MAX_RETRIES,
            );
            await jest.advanceTimersByTimeAsync(CONFIG.FETCH_HTML_TIMEOUT);
            const result = await promise;

            expect(result).toEqual({
                success: false,
                kind: "timeout",
                error: new Error("Request timed out"),
            });
            expect(timeoutSpy).toHaveBeenCalledWith(CONFIG.FETCH_HTML_TIMEOUT);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            timeoutSpy.mockRestore();
        }
    });
});

describe("domain key helpers", () => {
    test("validates DateKey strings and rejects rolled-over calendar dates", () => {
        expect(isValidDateKey("2026-02-28")).toBe(true);
        expect(isValidDateKey("2026-02-30")).toBe(false);
        expect(isValidDateKey("not-a-date")).toBe(false);
        expect(toDateKey("2026-02-28")).toBe(toDateKey("2026-02-28"));
        expect(toDateKey("2026-13-01")).toBeUndefined();
    });
});
