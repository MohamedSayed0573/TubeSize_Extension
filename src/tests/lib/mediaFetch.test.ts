import { describe, expect, spyOn, test } from "bun:test";

import { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";
import { Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { z } from "zod";

import { fetchBoundedText, fetchJson, fetchText } from "@/entrypoints/background/media/mediaFetch";

import { effectTest, runThroughWaits } from "../effectTest";
import { stubFetch } from "../fetchStub";

const BASE_OPTS = {
    fetchErrorPrefix: "Fetch failed",
    readErrorPrefix: "Read failed",
} as const;

const testClock = TestClock.testClockWith(Effect.succeed);

/** `AbortSignal.timeout` runs on real time, so tests that reach a deadline move it to the test clock. */
const stubDeadlines = Effect.fnUntraced(function* (overrideMs?: number) {
    const clock = yield* testClock;
    return yield* Effect.acquireRelease(
        Effect.sync(() =>
            spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
                const controller = new AbortController();
                const expire = Effect.sync(() =>
                    controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
                );
                Effect.runFork(
                    Effect.andThen(clock.sleep(Duration.millis(overrideMs ?? ms)), expire),
                );
                return controller.signal;
            }),
        ),
        (spy) => Effect.sync(() => spy.mockRestore()),
    );
});

function getRetryDelays(attemptTimestamps: readonly number[]): number[] {
    return attemptTimestamps
        .slice(1)
        .map((timestamp, index) => timestamp - attemptTimestamps[index]!);
}

describe("mediaFetch (fetchText & fetchJson)", () => {
    test(
        "retries with exponential backoff and throws classified network_error after exhausting retries",
        effectTest(function* () {
            const clock = yield* testClock;
            const attemptTimestamps: number[] = [];
            const fetchSpy = stubFetch(() => {
                attemptTimestamps.push(clock.currentTimeMillisUnsafe());
                return Promise.reject(new Error("failed"));
            });

            const error = yield* Effect.flip(
                runThroughWaits(
                    fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS),
                ),
            );

            expect(error).toBeInstanceOf(MediaEstimateError);
            expect(error.code).toBe("network_error");
            expect(error.status).toBeUndefined();
            expect(fetchSpy).toHaveBeenCalledTimes(4);
            expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000, 4000]);
        }),
    );

    test(
        "succeeds after 3 failed attempts",
        effectTest(function* () {
            const clock = yield* testClock;
            const attemptTimestamps: number[] = [];
            const sequence = [
                new Error("failed 1"),
                new Error("failed 2"),
                new Error("failed 3"),
                new Response("ok", { status: 200 }),
            ];
            const fetchSpy = stubFetch(() => {
                attemptTimestamps.push(clock.currentTimeMillisUnsafe());
                const next = sequence.shift();
                if (next instanceof Error) throw next;
                return next!;
            });

            const text = yield* runThroughWaits(
                fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS),
            );

            expect(text).toBe("ok");
            expect(fetchSpy).toHaveBeenCalledTimes(4);
            expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000, 4000]);
        }),
    );

    test(
        "does not retry on 4xx and classifies 400, 403, 404, 429, and exhausted 5xx",
        effectTest(function* () {
            const badReqSpy = stubFetch(() => new Response("Bad Request", { status: 400 }));
            const err400 = yield* Effect.flip(
                fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS),
            );
            expect(err400).toBeInstanceOf(MediaEstimateError);
            expect(err400.code).toBe("unknown");
            expect(err400.status).toBe(400);
            expect(badReqSpy).toHaveBeenCalledTimes(1);
            expect((yield* testClock).stateUnsafe().sleeps).toEqual([]);

            stubFetch(() => new Response("Forbidden", { status: 403 }));
            const err403 = yield* Effect.flip(
                fetchText("https://www.twitch.tv/videos/1", {
                    ...BASE_OPTS,
                    forbiddenCode: "members_only",
                }),
            );
            expect(err403.code).toBe("members_only");
            expect(err403.status).toBe(403);

            stubFetch(() => new Response("Too Many Requests", { status: 429 }));
            const err429 = yield* Effect.flip(
                fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS),
            );
            expect(err429.code).toBe("rate_limited");
            expect(err429.status).toBe(429);

            stubFetch(() => new Response("Not Found", { status: 404 }));
            const err404 = yield* Effect.flip(
                fetchText("https://kick.com/api/v1/stream/1/playback", {
                    ...BASE_OPTS,
                    notFoundCode: "stream_offline",
                }),
            );
            expect(err404.code).toBe("stream_offline");
            expect(err404.status).toBe(404);

            stubFetch(() => new Response("Service Unavailable", { status: 503 }));
            const err503 = yield* Effect.flip(
                runThroughWaits(
                    fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS),
                ),
            );
            expect(err503.code).toBe("network_error");
            expect(err503.status).toBe(503);
        }),
    );

    test(
        "does not retry when the request is aborted",
        effectTest(function* () {
            const fetchSpy = stubFetch(() =>
                Promise.reject(new DOMException("The operation was aborted.", "AbortError")),
            );

            const error = yield* Effect.flip(
                fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", BASE_OPTS),
            );

            expect(error).toBeInstanceOf(MediaEstimateError);
            expect(error.code).toBe("network_error");
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect((yield* testClock).stateUnsafe().sleeps).toEqual([]);
        }),
    );

    test(
        "creates a fresh per-attempt timeout signal so retries after backoff do not expire early",
        effectTest(function* () {
            const timeoutSpy = yield* stubDeadlines(500);
            const clock = yield* testClock;
            const attemptTimestamps: number[] = [];
            const seenSignals: Array<AbortSignal | null | undefined> = [];
            const sequence = [
                new Response("Server Error", { status: 503 }),
                new Response("Server Error", { status: 503 }),
                new Response("ok", { status: 200 }),
            ];

            stubFetch(async (_input, init) => {
                attemptTimestamps.push(clock.currentTimeMillisUnsafe());
                const signal = init?.signal;
                seenSignals.push(signal);
                if (signal?.aborted) {
                    throw signal.reason;
                }
                return sequence.shift()!;
            });

            const fiber = yield* Effect.forkChild(
                fetchText("https://www.youtube.com/watch?v=yaodD79Q4iE", {
                    ...BASE_OPTS,
                    maxRetries: 2,
                }),
            );
            yield* TestClock.adjust("1 second");
            yield* TestClock.adjust("2 seconds");

            expect(yield* Fiber.join(fiber)).toBe("ok");
            expect(getRetryDelays(attemptTimestamps)).toEqual([1000, 2000]);
            expect(timeoutSpy).toHaveBeenCalledTimes(3);
            expect(new Set(seenSignals).size).toBe(3);
            expect(seenSignals[0]?.aborted).toBe(true);
            expect(seenSignals[2]?.aborted).toBe(false);
        }),
    );

    test(
        "times out through the default-signal path when a request hangs past its deadline",
        effectTest(function* () {
            const timeoutSpy = yield* stubDeadlines();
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

            const fiber = yield* Effect.forkChild(
                Effect.flip(
                    fetchText("https://gql.twitch.tv/gql", {
                        ...BASE_OPTS,
                        init: { method: "POST" },
                    }),
                ),
            );
            yield* TestClock.adjust(CONFIG.FETCH_HTML_TIMEOUT);
            const error = yield* Fiber.join(fiber);

            expect(error).toBeInstanceOf(MediaEstimateError);
            expect(error.code).toBe("network_error");
            expect(timeoutSpy).toHaveBeenCalledWith(CONFIG.FETCH_HTML_TIMEOUT);
            expect(fetchSpy).toHaveBeenCalledTimes(1);
            expect((yield* testClock).stateUnsafe().sleeps).toEqual([]);
        }),
    );

    test(
        "fetchJson classifies malformed JSON and schema mismatches as MediaEstimateError with cause",
        effectTest(function* () {
            const schema = z.object({ id: z.string() });

            stubFetch(() => new Response("{not valid json", { status: 200 }));
            const jsonErr = yield* Effect.flip(
                fetchJson("https://kick.com/api/v1/video/1", schema, BASE_OPTS),
            );
            expect(jsonErr).toBeInstanceOf(MediaEstimateError);
            expect(jsonErr.code).toBe("unknown");
            expect(jsonErr.cause).toBeInstanceOf(SyntaxError);

            stubFetch(() => new Response(JSON.stringify({ id: 123 }), { status: 200 }));
            const schemaErr = yield* Effect.flip(
                fetchJson("https://kick.com/api/v1/video/1", schema, BASE_OPTS),
            );
            expect(schemaErr).toBeInstanceOf(MediaEstimateError);
            expect(schemaErr.code).toBe("unknown");
            expect(schemaErr.cause).toBeInstanceOf(z.ZodError);
        }),
    );

    test(
        "fetchBoundedText resets per-attempt timeouts across retries and stops retrying when cancelled during backoff",
        effectTest(function* () {
            const timeoutSpy = yield* stubDeadlines();

            const sequence = [
                new Response("Server Error", { status: 503 }),
                new Response("ok", { status: 200 }),
            ];
            stubFetch(async (_input, init) => {
                if (init?.signal?.aborted) throw init.signal.reason;
                return sequence.shift()!;
            });

            const retried = yield* Effect.forkChild(
                fetchBoundedText("https://cdn.example.com/master.m3u8", {
                    ...BASE_OPTS,
                    timeoutMs: 500,
                    maxRetries: 1,
                }),
            );
            yield* TestClock.adjust("1 second");
            expect(yield* Fiber.join(retried)).toEqual({
                text: "ok",
                url: "https://cdn.example.com/master.m3u8",
            });
            expect(timeoutSpy).toHaveBeenCalledTimes(2);

            const abortFetchSpy = stubFetch(() => new Response("Server Error", { status: 503 }));
            const cancelled = yield* Effect.forkChild(
                fetchBoundedText("https://cdn.example.com/master.m3u8", {
                    ...BASE_OPTS,
                    timeoutMs: 5000,
                    maxRetries: 2,
                }),
            );

            yield* TestClock.adjust("500 millis");
            yield* Fiber.interrupt(cancelled);
            expect(Exit.hasInterrupts(yield* Fiber.await(cancelled))).toBe(true);
            yield* TestClock.adjust("10 seconds");
            expect(abortFetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "cancelling while the body is being read aborts the request",
        effectTest(function* () {
            const bodyRequested = Promise.withResolvers<AbortSignal | null | undefined>();
            stubFetch(
                (_input, init) =>
                    new Response(
                        new ReadableStream({
                            pull() {
                                bodyRequested.resolve(init?.signal);
                                return new Promise(() => undefined);
                            },
                        }),
                    ),
            );
            const fiber = yield* Effect.forkChild(
                fetchBoundedText("https://cdn.example.com/master.m3u8", BASE_OPTS),
            );

            const requestSignal = yield* Effect.promise(() => bodyRequested.promise);
            expect(requestSignal?.aborted).toBe(false);
            yield* Fiber.interrupt(fiber);
            expect(Exit.hasInterrupts(yield* Fiber.await(fiber))).toBe(true);
            expect(requestSignal?.aborted).toBe(true);
        }),
    );

    test(
        "fetchBoundedText stream-caps chunked bodies without Content-Length and decodes split UTF-8",
        effectTest(function* () {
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
            const decoded = yield* fetchBoundedText("https://cdn.example.com/split.m3u8", {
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
            const oversizedErr = yield* Effect.flip(
                fetchBoundedText("https://cdn.example.com/huge.m3u8", {
                    ...BASE_OPTS,
                    maxBytes: 10,
                    tooLargeCode: "unavailable",
                }),
            );

            expect(oversizedErr).toBeInstanceOf(MediaEstimateError);
            expect(oversizedErr.code).toBe("unavailable");
            expect(cancelled).toBe(true);
            expect(pulls).toBeLessThanOrEqual(3);
        }),
    );
});
