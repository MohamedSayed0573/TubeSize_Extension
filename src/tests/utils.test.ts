import { describe, expect, spyOn, test } from "bun:test";

import CONFIG from "@lib/constants";
import { isValidDateKey, toDateKey } from "@lib/dateUtils";
import { fetchAndRetry } from "@lib/utils";

import { stubFastTimeouts, stubFetch, stubFetchSequence } from "./fetchStub";

describe("fetchAndRetry", () => {
    test("should fail after exhausting all retries", async () => {
        const timers = stubFastTimeouts();
        const fetchSpy = stubFetch(() => Promise.reject(new Error("failed")));

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        expect(result).toEqual({
            success: false,
            kind: "network",
            error: new Error("failed"),
        });
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(timers.delays).toEqual([1000, 2000, 4000]);
    });

    test("should succeed after 3 failed attempts", async () => {
        const response = new Response("ok", { status: 200 });
        const timers = stubFastTimeouts();
        const fetchSpy = stubFetchSequence([
            new Error("failed 1"),
            new Error("failed 2"),
            new Error("failed 3"),
            response,
        ]);

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        expect(result).toEqual({
            success: true,
            response,
        });
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(timers.delays).toEqual([1000, 2000, 4000]);
    });

    test("should not retry on client errors 4xx", async () => {
        const timers = stubFastTimeouts();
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
        expect(timers.delays).toEqual([]);
    });

    test("preserves HTTP status on 429 rate-limit and exhausted 5xx responses", async () => {
        stubFastTimeouts();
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
        const serverErrorResult = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            2,
        );
        expect(serverErrorResult).toEqual({
            success: false,
            kind: "http",
            status: 503,
            error: new Error("Server Error: 503"),
        });
    });

    test("should retry on server errors 5xx", async () => {
        const okResponse = new Response("ok", { status: 200 });
        const timers = stubFastTimeouts();
        stubFetchSequence([new Response("Server Error", { status: 500 }), okResponse]);

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
        );
        expect(result).toEqual({
            success: true,
            response: okResponse,
        });
        expect(timers.delays).toEqual([1000]);
    });

    test("should not retry when the request is aborted", async () => {
        const abortError = new DOMException("Aborted", "AbortError");
        const timers = stubFastTimeouts();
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
        expect(timers.delays).toEqual([]);
    });

    test("should not retry or sleep when AbortSignal.timeout() fires", async () => {
        const timers = stubFastTimeouts();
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

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            { signal: AbortSignal.timeout(15) },
            CONFIG.DEFAULT_MAX_RETRIES,
        );

        expect(result).toEqual({
            success: false,
            kind: "timeout",
            error: new Error("Request timed out"),
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(timers.delays).toEqual([]);
    });

    test("should not retry when options.signal is aborted with a custom reason", async () => {
        const controller = new AbortController();
        const timers = stubFastTimeouts();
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
        expect(timers.delays).toEqual([]);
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
        const realTimeout = AbortSignal.timeout.bind(AbortSignal);
        const timeoutSpy = spyOn(AbortSignal, "timeout").mockImplementation(() => realTimeout(25));
        // Longer than the 25ms per-attempt timer so a single pre-loop signal would abort.
        const timers = stubFastTimeouts({ delayMs: 35 });
        const seenSignals: Array<AbortSignal | null | undefined> = [];
        let attempts = 0;

        stubFetch(async (_input, init) => {
            const signal = init?.signal;
            seenSignals.push(signal);
            if (signal?.aborted) {
                throw signal.reason;
            }
            attempts++;
            if (attempts < 3) {
                return new Response("Server Error", { status: 503 });
            }
            return new Response("ok", { status: 200 });
        });

        try {
            const result = await fetchAndRetry(
                "https://www.youtube.com/watch?v=yaodD79Q4iE",
                {},
                2,
            );

            expect(result.success).toBe(true);
            expect(timers.delays).toEqual([1000, 2000]);
            expect(timeoutSpy).toHaveBeenCalledTimes(3);
            expect(seenSignals).toHaveLength(3);
            expect(new Set(seenSignals).size).toBe(3);
            expect(seenSignals[2]?.aborted).toBe(false);
        } finally {
            timeoutSpy.mockRestore();
        }
    });

    test("times out through the default-signal path when a request hangs past its deadline", async () => {
        const realTimeout = AbortSignal.timeout.bind(AbortSignal);
        const timeoutSpy = spyOn(AbortSignal, "timeout").mockImplementation(() => realTimeout(15));
        const timers = stubFastTimeouts();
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
            const result = await fetchAndRetry(
                "https://gql.twitch.tv/gql",
                { method: "POST" },
                CONFIG.DEFAULT_MAX_RETRIES,
            );

            expect(result).toEqual({
                success: false,
                kind: "timeout",
                error: new Error("Request timed out"),
            });
            expect(timeoutSpy).toHaveBeenCalledWith(CONFIG.FETCH_HTML_TIMEOUT);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(timers.delays).toEqual([]);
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
