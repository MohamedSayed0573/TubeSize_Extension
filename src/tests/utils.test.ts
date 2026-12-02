import { describe, expect, jest, spyOn, test } from "bun:test";

import CONFIG from "@lib/constants";
import { isValidDateKey, toDateKey } from "@lib/dateUtils";
import { fetchAndRetry } from "@lib/utils";

describe("fetchAndRetry", () => {
    test("should fail after exhausting all retries", async () => {
        const fetchMock = jest.fn().mockRejectedValue(new Error("failed"));
        const delays: number[] = [];

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
            async (ms) => {
                delays.push(ms);
            },
            fetchMock,
        );
        expect(result).toEqual({
            success: false,
            kind: "network",
            error: new Error("failed"),
        });
        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(delays).toEqual([1000, 2000, 4000]);
    });

    test("should succeed after 3 failed attempts", async () => {
        const response = { status: 200, ok: true } as unknown as Response;
        const fetchMock = jest
            .fn()
            .mockRejectedValueOnce(new Error("failed 1"))
            .mockRejectedValueOnce(new Error("failed 2"))
            .mockRejectedValueOnce(new Error("failed 3"))
            .mockResolvedValueOnce(response);
        const delays: number[] = [];

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
            async (ms) => {
                delays.push(ms);
            },
            fetchMock,
        );
        expect(result).toEqual({
            success: true,
            response,
        });
        expect(fetchMock).toHaveBeenCalledTimes(4);
        expect(delays).toEqual([1000, 2000, 4000]);
    });

    test("should not retry on client errors 4xx", async () => {
        const fetchMock = jest.fn().mockResolvedValue({
            status: 400,
            ok: false,
        });
        const delays: number[] = [];

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
            async (ms) => {
                delays.push(ms);
            },
            fetchMock,
        );
        expect(result).toEqual({
            success: false,
            kind: "http",
            status: 400,
            error: new Error("Client Error: 400, won't retry"),
        });

        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(delays).toEqual([]);
    });

    test("preserves HTTP status on 429 rate-limit and exhausted 5xx responses", async () => {
        const rateLimitResult = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
            async () => {},
            async () => new Response("Too Many Requests", { status: 429 }),
        );
        expect(rateLimitResult).toEqual({
            success: false,
            kind: "http",
            status: 429,
            error: new Error("Client Error: 429, won't retry"),
        });

        const serverErrorResult = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            2,
            async () => {},
            async () => new Response("Service Unavailable", { status: 503 }),
        );
        expect(serverErrorResult).toEqual({
            success: false,
            kind: "http",
            status: 503,
            error: new Error("Server Error: 503"),
        });
    });

    test("should retry on server errors 5xx", async () => {
        const fetchMock = jest
            .fn()
            .mockResolvedValueOnce({
                status: 500,
                ok: false,
            })
            .mockResolvedValueOnce({
                status: 200,
                ok: true,
            });
        const delays: number[] = [];

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
            async (ms) => {
                delays.push(ms);
            },
            fetchMock,
        );
        expect(result).toEqual({
            success: true,
            response: {
                status: 200,
                ok: true,
            } as unknown as Response,
        });
        expect(delays).toEqual([1000]);
    });

    test("should not retry when the request is aborted", async () => {
        const abortError = new DOMException("Aborted", "AbortError");
        const fetchMock = jest.fn().mockRejectedValue(abortError);
        const delays: number[] = [];

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            {},
            CONFIG.DEFAULT_MAX_RETRIES,
            async (ms) => {
                delays.push(ms);
            },
            fetchMock,
        );
        expect(result).toEqual({
            success: false,
            kind: "aborted",
            error: new Error("Request aborted"),
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(delays).toEqual([]);
    });

    test("should not retry or sleep when AbortSignal.timeout() fires", async () => {
        const fetchMock = jest.fn(
            (_input: string | URL, init?: RequestInit) =>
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
        const delays: number[] = [];

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            { signal: AbortSignal.timeout(15) },
            CONFIG.DEFAULT_MAX_RETRIES,
            async (ms) => {
                delays.push(ms);
            },
            fetchMock,
        );

        expect(result).toEqual({
            success: false,
            kind: "timeout",
            error: new Error("Request timed out"),
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(delays).toEqual([]);
    });

    test("should not retry when options.signal is aborted with a custom reason", async () => {
        const controller = new AbortController();
        const fetchMock = jest.fn(async () => {
            controller.abort(new Error("cancelled by caller"));
            throw new Error("cancelled by caller");
        });
        const delays: number[] = [];

        const result = await fetchAndRetry(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            { signal: controller.signal },
            CONFIG.DEFAULT_MAX_RETRIES,
            async (ms) => {
                delays.push(ms);
            },
            fetchMock,
        );

        expect(result).toEqual({
            success: false,
            kind: "aborted",
            error: new Error("Request aborted"),
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(delays).toEqual([]);
    });

    test("attaches a default timeout AbortSignal with CONFIG.FETCH_HTML_TIMEOUT when caller omits options.signal", async () => {
        const timeoutSpy = spyOn(AbortSignal, "timeout");
        const seenSignals: Array<AbortSignal | null | undefined> = [];
        const fetchMock = jest.fn(async (_input: string | URL, init?: RequestInit) => {
            seenSignals.push(init?.signal);
            return new Response("ok", { status: 200 });
        });

        try {
            const result = await fetchAndRetry(
                "https://gql.twitch.tv/gql",
                { method: "POST" },
                0,
                async () => {},
                fetchMock,
            );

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
        const seenSignals: Array<AbortSignal | null | undefined> = [];
        let attempts = 0;

        const fetchMock = jest.fn(async (_input: string | URL, init?: RequestInit) => {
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
                // Longer than the 25ms per-attempt timer so a single pre-loop signal would abort.
                async () => {
                    await new Promise((resolve) => setTimeout(resolve, 35));
                },
                fetchMock,
            );

            expect(result.success).toBe(true);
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
        const delays: number[] = [];
        const fetchMock = jest.fn(
            (_input: string | URL, init?: RequestInit) =>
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
                async (ms) => {
                    delays.push(ms);
                },
                fetchMock,
            );

            expect(result).toEqual({
                success: false,
                kind: "timeout",
                error: new Error("Request timed out"),
            });
            expect(timeoutSpy).toHaveBeenCalledWith(CONFIG.FETCH_HTML_TIMEOUT);
            expect(fetchMock).toHaveBeenCalledTimes(1);
            expect(delays).toEqual([]);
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
