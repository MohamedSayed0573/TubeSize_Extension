import { describe, expect, spyOn, test } from "bun:test";

import type { MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";
import { Duration, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { z } from "zod";

import {
    fetchBoundedText,
    fetchJson,
    fetchText,
    type FetchTextOptions,
    probeContentLength,
    probeMediaHeader,
} from "@/entrypoints/background/media/mediaFetch";

import { effectTest } from "../effectTest";
import { stubFetch } from "../fetchStub";

const MANIFEST_URL = "https://cdn.example.com/master.m3u8";
const BASE_OPTS = {
    fetchErrorPrefix: "Fetch failed",
    readErrorPrefix: "Read failed",
} as const;

const testClock = TestClock.testClockWith(Effect.succeed);

/** Runs an effect to completion, advancing the test clock past every wait. */
const runThroughWaits = Effect.fnUntraced(function* <A, E>(effect: Effect.Effect<A, E>) {
    const fiber = yield* Effect.forkChild(effect);
    while (fiber.pollUnsafe() === undefined) yield* TestClock.adjust("1 second");
    return yield* Fiber.join(fiber);
});

/** `AbortSignal.timeout` runs on real time, so tests that reach a deadline move it to the test clock. */
const stubDeadlines = Effect.gen(function* () {
    const clock = yield* testClock;
    const spy = spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        const expire = Effect.sync(() =>
            controller.abort(new DOMException("The operation timed out.", "TimeoutError")),
        );
        Effect.runFork(Effect.andThen(clock.sleep(Duration.millis(ms)), expire));
        return controller.signal;
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => spy.mockRestore()));
});

describe("mediaFetch", () => {
    test.each([
        ["a network failure", undefined, () => Promise.reject(new Error("failed"))],
        ["HTTP 503", 503, () => new Response("Service Unavailable", { status: 503 })],
    ])(
        "retries %s with exponential backoff, then fails with network_error",
        effectTest(function* (_case, status, respond) {
            const clock = yield* testClock;
            const attemptTimes: number[] = [];
            stubFetch(() => {
                attemptTimes.push(clock.currentTimeMillisUnsafe());
                return respond();
            });

            const error = yield* Effect.flip(runThroughWaits(fetchText(MANIFEST_URL, BASE_OPTS)));

            expect(error.code).toBe("network_error");
            expect(error.status).toBe(status);
            expect(attemptTimes).toEqual([0, 1000, 3000, 7000]);
        }),
    );

    test.each<[number, MediaEstimateErrorCode, Partial<FetchTextOptions>]>([
        [400, "unknown", {}],
        [403, "restricted_content", {}],
        [403, "members_only", { forbiddenCode: "members_only" }],
        [404, "unavailable", {}],
        [404, "stream_offline", { notFoundCode: "stream_offline" }],
        [429, "rate_limited", {}],
    ])(
        "classifies HTTP %i as %s without retrying",
        effectTest(function* (status, code, options) {
            const fetchSpy = stubFetch(() => new Response("", { status }));

            const error = yield* Effect.flip(fetchText(MANIFEST_URL, { ...BASE_OPTS, ...options }));

            expect(error).toMatchObject({ code, status });
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "does not retry when the request is aborted",
        effectTest(function* () {
            const fetchSpy = stubFetch(() =>
                Promise.reject(new DOMException("The operation was aborted.", "AbortError")),
            );

            const error = yield* Effect.flip(fetchText(MANIFEST_URL, BASE_OPTS));

            expect(error.code).toBe("network_error");
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "gives each retry its own deadline",
        effectTest(function* () {
            yield* stubDeadlines;
            const statuses = [503, 503, 200];
            stubFetch(async (_input, init) => {
                init?.signal?.throwIfAborted();
                return new Response("ok", { status: statuses.shift() });
            });

            const text = yield* runThroughWaits(
                fetchText(MANIFEST_URL, { ...BASE_OPTS, timeoutMs: 500 }),
            );

            expect(text).toBe("ok");
        }),
    );

    test(
        "fails without retrying when a request hangs past its deadline",
        effectTest(function* () {
            yield* stubDeadlines;
            const fetchSpy = stubFetch(
                (_input, init) =>
                    new Promise((_resolve, reject) => {
                        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
                    }),
            );

            const fiber = yield* Effect.forkChild(Effect.flip(fetchText(MANIFEST_URL, BASE_OPTS)));
            yield* TestClock.adjust(CONFIG.FETCH_HTML_TIMEOUT - 1);
            expect(fiber.pollUnsafe()).toBeUndefined();
            yield* TestClock.adjust(1);

            expect((yield* Fiber.join(fiber)).code).toBe("network_error");
            expect(fetchSpy).toHaveBeenCalledTimes(1);
        }),
    );

    test(
        "stops retrying when cancelled during backoff",
        effectTest(function* () {
            const fetchSpy = stubFetch(() => new Response("Server Error", { status: 503 }));
            const fiber = yield* Effect.forkChild(fetchText(MANIFEST_URL, BASE_OPTS));

            yield* TestClock.adjust("500 millis");
            yield* Fiber.interrupt(fiber);
            yield* TestClock.adjust("10 seconds");

            expect(fetchSpy).toHaveBeenCalledTimes(1);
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
            const fiber = yield* Effect.forkChild(fetchBoundedText(MANIFEST_URL, BASE_OPTS));

            const requestSignal = yield* Effect.promise(() => bodyRequested.promise);
            expect(requestSignal?.aborted).toBe(false);
            yield* Fiber.interrupt(fiber);
            expect(requestSignal?.aborted).toBe(true);
        }),
    );

    test.each([
        ["fetchText", Effect.asVoid(fetchText(MANIFEST_URL, BASE_OPTS))],
        ["fetchBoundedText", Effect.asVoid(fetchBoundedText(MANIFEST_URL, BASE_OPTS))],
    ])(
        "%s classifies a body that breaks mid-read as network_error",
        effectTest(function* (_name, request) {
            const body = new ReadableStream({
                start: (controller) => controller.error(new TypeError("Body stream interrupted")),
            });
            stubFetch(() => new Response(body));

            expect((yield* Effect.flip(request)).code).toBe("network_error");
        }),
    );

    test.each([
        ["malformed JSON", "{not valid json", SyntaxError],
        ["an unexpected shape", '{"id":123}', z.ZodError],
    ])(
        "fetchJson classifies %s as unknown and keeps the cause",
        effectTest(function* (_case, body, causeType) {
            stubFetch(() => new Response(body));

            const error = yield* Effect.flip(
                fetchJson(MANIFEST_URL, z.object({ id: z.string() }), BASE_OPTS),
            );

            expect(error.code).toBe("unknown");
            expect(error.cause).toBeInstanceOf(causeType);
        }),
    );

    test(
        "fetchBoundedText decodes UTF-8 characters split across chunks",
        effectTest(function* () {
            const bytes = new TextEncoder().encode("héllo 🌍");
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(bytes.slice(0, 2));
                    controller.enqueue(bytes.slice(2, 9));
                    controller.enqueue(bytes.slice(9));
                    controller.close();
                },
            });
            stubFetch(() => new Response(body));

            const { text } = yield* fetchBoundedText(MANIFEST_URL, {
                ...BASE_OPTS,
                maxBytes: bytes.byteLength,
            });

            expect(text).toBe("héllo 🌍");
        }),
    );

    test(
        "fetchBoundedText stops downloading a body over the limit",
        effectTest(function* () {
            let cancelled = false;
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new Uint8Array(6));
                    controller.enqueue(new Uint8Array(6));
                },
                cancel() {
                    cancelled = true;
                },
            });
            stubFetch(() => new Response(body));

            const error = yield* Effect.flip(
                fetchBoundedText(MANIFEST_URL, { ...BASE_OPTS, maxBytes: 10 }),
            );

            expect(error.code).toBe("no_formats");
            expect(cancelled).toBe(true);
        }),
    );
});

describe("mediaFetch (range probes)", () => {
    test(
        "probeContentLength sends a Range bytes=0-0 GET and reads Content-Range on HTTP 206",
        effectTest(function* () {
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

            const size = yield* probeContentLength("https://cdn.example.com/video.mp4", {
                credentials: "include",
            });

            expect(size).toBe(5_242_880);
            expect(requests).toEqual([
                { method: "GET", range: "bytes=0-0", credentials: "include" },
            ]);
        }),
    );

    test(
        "probeContentLength reads Content-Length when the server returns HTTP 200",
        effectTest(function* () {
            stubFetch(
                () =>
                    new Response(null, {
                        status: 200,
                        headers: { "content-length": "4096000" },
                    }),
            );

            expect(yield* probeContentLength("https://cdn.example.com/clip.mp4")).toBe(4_096_000);
        }),
    );

    test(
        "probeContentLength returns undefined on invalid Content-Range, non-ok status, or fetch failure",
        effectTest(function* () {
            stubFetch(
                () =>
                    new Response(null, {
                        status: 206,
                        headers: { "content-length": "1", "content-range": "bytes 0-0/*" },
                    }),
            );
            expect(yield* probeContentLength("https://cdn.example.com/video.mp4")).toBeUndefined();

            stubFetch(() => new Response(null, { status: 403 }));
            expect(yield* probeContentLength("https://cdn.example.com/video.mp4")).toBeUndefined();

            stubFetch(() => Promise.reject(new Error("network down")));
            expect(yield* probeContentLength("https://cdn.example.com/video.mp4")).toBeUndefined();
        }),
    );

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
