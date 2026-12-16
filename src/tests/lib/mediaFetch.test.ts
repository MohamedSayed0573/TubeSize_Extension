import { beforeEach, describe, expect, jest, spyOn, test } from "bun:test";

import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";
import { z } from "zod";

import {
    fetchBoundedText,
    fetchJson,
    fetchText,
    probeContentLength,
    probeMediaHeader,
} from "@/entrypoints/background/media/mediaFetch";

import { stubFetch } from "../fetchStub";

const BASE_OPTS = {
    fetchErrorPrefix: "Fetch failed",
    readErrorPrefix: "Read failed",
} as const;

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

describe("mediaFetch (fetchText & fetchJson)", () => {
    beforeEach(() => {
        jest.useFakeTimers();
    });

    test("retries with exponential backoff and throws classified network_error after exhausting retries", async () => {
        const attemptTimestamps: number[] = [];
        const fetchSpy = stubFetch(() => {
            attemptTimestamps.push(Date.now());
            return Promise.reject(new Error("failed"));
        });

        const promise = fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS).catch(
            (err: unknown) => err,
        );
        await jest.runAllTimersAsync();
        const error = await promise;

        expect(error).toBeInstanceOf(MediaEstimateError);
        expect((error as MediaEstimateError).code).toBe("network_error");
        expect((error as MediaEstimateError).status).toBeUndefined();
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000, 4000]);
    });

    test("succeeds after 3 failed attempts", async () => {
        const attemptTimestamps: number[] = [];
        const sequence = [
            new Error("failed 1"),
            new Error("failed 2"),
            new Error("failed 3"),
            new Response("ok", { status: 200 }),
        ];
        const fetchSpy = stubFetch(() => {
            attemptTimestamps.push(Date.now());
            const next = sequence.shift();
            if (next instanceof Error) throw next;
            return next!;
        });

        const promise = fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS);
        await jest.runAllTimersAsync();

        expect(await promise).toBe("ok");
        expect(fetchSpy).toHaveBeenCalledTimes(4);
        expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000, 4000]);
    });

    test("does not retry on 4xx and classifies 400, 403, 404, 429, and exhausted 5xx", async () => {
        const badReqSpy = stubFetch(() => new Response("Bad Request", { status: 400 }));
        const err400 = await fetchText(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            BASE_OPTS,
        ).catch((err: unknown) => err);
        expect(err400).toBeInstanceOf(MediaEstimateError);
        expect((err400 as MediaEstimateError).code).toBe("unknown");
        expect((err400 as MediaEstimateError).status).toBe(400);
        expect(badReqSpy).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);

        stubFetch(() => new Response("Forbidden", { status: 403 }));
        const err403 = await fetchText("https://www.twitch.tv/videos/1", {
            ...BASE_OPTS,
            forbiddenCode: "members_only",
        }).catch((err: unknown) => err);
        expect((err403 as MediaEstimateError).code).toBe("members_only");
        expect((err403 as MediaEstimateError).status).toBe(403);

        stubFetch(() => new Response("Too Many Requests", { status: 429 }));
        const err429 = await fetchText(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            BASE_OPTS,
        ).catch((err: unknown) => err);
        expect((err429 as MediaEstimateError).code).toBe("rate_limited");
        expect((err429 as MediaEstimateError).status).toBe(429);

        stubFetch(() => new Response("Not Found", { status: 404 }));
        const err404 = await fetchText("https://kick.com/api/v1/stream/1/playback", {
            ...BASE_OPTS,
            notFoundCode: "stream_offline",
        }).catch((err: unknown) => err);
        expect((err404 as MediaEstimateError).code).toBe("stream_offline");
        expect((err404 as MediaEstimateError).status).toBe(404);

        stubFetch(() => new Response("Service Unavailable", { status: 503 }));
        const err503Promise = fetchText(
            "https://www.youtube.com/watch?v=yaodD79Q4iE",
            BASE_OPTS,
        ).catch((err: unknown) => err);
        await jest.runAllTimersAsync();
        const err503 = await err503Promise;
        expect((err503 as MediaEstimateError).code).toBe("network_error");
        expect((err503 as MediaEstimateError).status).toBe(503);
    });

    test("does not retry when caller signal is aborted", async () => {
        const controller = new AbortController();
        controller.abort("cancelled");
        const fetchSpy = stubFetch(() => Promise.reject(controller.signal.reason));

        const error = await fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", {
            ...BASE_OPTS,
            init: { signal: controller.signal },
        }).catch((err: unknown) => err);

        expect(error).toBeInstanceOf(MediaEstimateError);
        expect((error as MediaEstimateError).code).toBe("network_error");
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test("creates a fresh per-attempt timeout signal so retries after backoff do not expire early", async () => {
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
            const promise = fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", {
                ...BASE_OPTS,
                maxRetries: 2,
            });
            await jest.advanceTimersByTimeAsync(1000);
            await jest.advanceTimersByTimeAsync(2000);

            expect(await promise).toBe("ok");
            expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000]);
            expect(timeoutSpy).toHaveBeenCalledTimes(3);
            expect(new Set(seenSignals).size).toBe(3);
            expect(seenSignals[0]?.aborted).toBe(true);
            expect(seenSignals[2]?.aborted).toBe(false);
        } finally {
            timeoutSpy.mockRestore();
            jest.clearAllTimers();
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
            const promise = fetchText("https://gql.twitch.tv/gql", {
                ...BASE_OPTS,
                init: { method: "POST" },
            }).catch((err: unknown) => err);
            await jest.advanceTimersByTimeAsync(CONFIG.FETCH_HTML_TIMEOUT);
            const error = await promise;

            expect(error).toBeInstanceOf(MediaEstimateError);
            expect((error as MediaEstimateError).code).toBe("network_error");
            expect(timeoutSpy).toHaveBeenCalledWith(CONFIG.FETCH_HTML_TIMEOUT);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect(jest.getTimerCount()).toBe(0);
        } finally {
            timeoutSpy.mockRestore();
            jest.clearAllTimers();
        }
    });

    test("fetchJson classifies malformed JSON and schema mismatches as MediaEstimateError with cause", async () => {
        const schema = z.object({ id: z.string() });

        stubFetch(() => new Response("{not valid json", { status: 200 }));
        const jsonErr = await fetchJson("https://kick.com/api/v1/video/1", schema, BASE_OPTS).catch(
            (err: unknown) => err,
        );
        expect(jsonErr).toBeInstanceOf(MediaEstimateError);
        expect((jsonErr as MediaEstimateError).code).toBe("unknown");
        expect((jsonErr as MediaEstimateError).cause).toBeInstanceOf(SyntaxError);

        stubFetch(() => new Response(JSON.stringify({ id: 123 }), { status: 200 }));
        const schemaErr = await fetchJson(
            "https://kick.com/api/v1/video/1",
            schema,
            BASE_OPTS,
        ).catch((err: unknown) => err);
        expect(schemaErr).toBeInstanceOf(MediaEstimateError);
        expect((schemaErr as MediaEstimateError).code).toBe("unknown");
        expect((schemaErr as MediaEstimateError).cause).toBeInstanceOf(z.ZodError);
    });

    test("fetchBoundedText resets per-attempt timeouts across retries and aborts backoff on caller signal", async () => {
        const timeoutSpy = spyOn(AbortSignal, "timeout").mockImplementation(fakeAbortSignalTimeout);

        try {
            const caller = new AbortController();
            const sequence = [
                new Response("Server Error", { status: 503 }),
                new Response("ok", { status: 200 }),
            ];
            stubFetch(async (_input, init) => {
                if (init?.signal?.aborted) throw init.signal.reason;
                return sequence.shift()!;
            });

            const okPromise = fetchBoundedText("https://cdn.example.com/master.m3u8", {
                ...BASE_OPTS,
                init: { signal: caller.signal },
                timeoutMs: 500,
                maxRetries: 1,
            });
            await jest.advanceTimersByTimeAsync(1000);
            expect(await okPromise).toEqual({
                text: "ok",
                url: "https://cdn.example.com/master.m3u8",
            });
            expect(timeoutSpy).toHaveBeenCalledTimes(2);
        } finally {
            timeoutSpy.mockRestore();
            jest.clearAllTimers();
        }

        const cancelDuringBackoff = new AbortController();
        const abortFetchSpy = stubFetch(() => new Response("Server Error", { status: 503 }));
        const abortedPromise = fetchBoundedText("https://cdn.example.com/master.m3u8", {
            ...BASE_OPTS,
            init: { signal: cancelDuringBackoff.signal },
            timeoutMs: 5000,
            maxRetries: 2,
        }).catch((err: unknown) => err);

        await Promise.resolve();
        await Promise.resolve();
        expect(jest.getTimerCount()).toBe(1);
        cancelDuringBackoff.abort("user cancelled");
        const err = await abortedPromise;

        expect(err).toBeInstanceOf(MediaEstimateError);
        expect((err as MediaEstimateError).code).toBe("network_error");
        expect(abortFetchSpy).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    test("fetchBoundedText stream-caps chunked bodies without Content-Length and decodes split UTF-8", async () => {
        const utf8Bytes = new TextEncoder().encode("héllo 🌍");
        const splitBody = new ReadableStream<Uint8Array>({
            start(controller) {
                controller.enqueue(utf8Bytes.slice(0, 2));
                controller.enqueue(utf8Bytes.slice(2, 9));
                controller.enqueue(utf8Bytes.slice(9));
                controller.close();
            },
        });
        stubFetch(() => new Response(splitBody, { status: 200 }));
        const decoded = await fetchBoundedText("https://cdn.example.com/split.m3u8", {
            ...BASE_OPTS,
            maxBytes: utf8Bytes.byteLength,
        });
        expect(decoded.text).toBe("héllo 🌍");

        let pulls = 0;
        let cancelled = false;
        const oversizedBody = new ReadableStream<Uint8Array>({
            pull(controller) {
                pulls += 1;
                if (pulls > 20) {
                    controller.close();
                    return;
                }
                controller.enqueue(new Uint8Array(6).fill(65));
            },
            cancel() {
                cancelled = true;
            },
        });
        stubFetch(() => new Response(oversizedBody, { status: 200 }));
        const oversizedErr = await fetchBoundedText("https://cdn.example.com/huge.m3u8", {
            ...BASE_OPTS,
            maxBytes: 10,
            tooLargeCode: "unavailable",
        }).catch((err: unknown) => err);

        expect(oversizedErr).toBeInstanceOf(MediaEstimateError);
        expect((oversizedErr as MediaEstimateError).code).toBe("unavailable");
        expect(cancelled).toBe(true);
        expect(pulls).toBeLessThanOrEqual(3);
    });
});

describe("mediaFetch (range probes)", () => {
    test("probeContentLength sends a Range bytes=0-0 GET and reads Content-Range on HTTP 206", async () => {
        const requests: Array<{
            method?: string;
            range?: string;
            credentials?: RequestCredentials;
        }> = [];
        stubFetch((_input, init) => {
            const headers = new Headers(init?.headers);
            requests.push({
                method: init?.method,
                range: headers.get("range") ?? undefined,
                credentials: init?.credentials,
            });
            return new Response(null, {
                status: 206,
                headers: {
                    "content-length": "1",
                    "content-range": "bytes 0-0/5242880",
                },
            });
        });

        const size = await probeContentLength("https://cdn.example.com/video.mp4", {
            credentials: "include",
        });

        expect(size).toBe(5_242_880);
        expect(requests).toEqual([{ method: "GET", range: "bytes=0-0", credentials: "include" }]);
    });

    test("probeContentLength reads Content-Length when the server returns HTTP 200", async () => {
        stubFetch(
            () =>
                new Response(null, {
                    status: 200,
                    headers: { "content-length": "4096000" },
                }),
        );

        expect(await probeContentLength("https://cdn.example.com/clip.mp4")).toBe(4_096_000);
    });

    test("probeContentLength returns undefined on invalid Content-Range, non-ok status, or fetch failure", async () => {
        stubFetch(
            () =>
                new Response(null, {
                    status: 206,
                    headers: { "content-length": "1", "content-range": "bytes 0-0/*" },
                }),
        );
        expect(await probeContentLength("https://cdn.example.com/video.mp4")).toBeUndefined();

        stubFetch(() => new Response(null, { status: 403 }));
        expect(await probeContentLength("https://cdn.example.com/video.mp4")).toBeUndefined();

        stubFetch(() => Promise.reject(new Error("network down")));
        expect(await probeContentLength("https://cdn.example.com/video.mp4")).toBeUndefined();
    });

    test("probeMediaHeader requests a 4 KB Range GET, reads the prefix, and reports totalBytes", async () => {
        const requests: Array<{ method?: string; range?: string }> = [];
        let pullCount = 0;
        let cancelled = false;
        stubFetch((_input, init) => {
            const headers = new Headers(init?.headers);
            requests.push({ method: init?.method, range: headers.get("range") ?? undefined });
            const body = new ReadableStream<Uint8Array>({
                pull(controller) {
                    pullCount += 1;
                    controller.enqueue(new Uint8Array(2048).fill(65));
                    if (pullCount >= 10) controller.close();
                },
                cancel() {
                    cancelled = true;
                },
            });
            return new Response(body, {
                status: 206,
                headers: { "content-range": "bytes 0-4095/9876543" },
            });
        });

        const probe = await probeMediaHeader("https://cdn.example.com/video.mp4");

        expect(requests).toEqual([{ method: "GET", range: "bytes=0-4095" }]);
        expect(probe?.totalBytes).toBe(9_876_543);
        expect(cancelled).toBe(true);
        expect(pullCount).toBeLessThanOrEqual(3);
    });

    test("probeMediaHeader returns undefined on non-ok status or fetch failure", async () => {
        stubFetch(() => new Response(null, { status: 404 }));
        expect(await probeMediaHeader("https://cdn.example.com/video.mp4")).toBeUndefined();

        stubFetch(() => Promise.reject(new Error("network down")));
        expect(await probeMediaHeader("https://cdn.example.com/video.mp4")).toBeUndefined();
    });
});
