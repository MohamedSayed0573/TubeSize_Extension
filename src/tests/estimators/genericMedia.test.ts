import { describe, expect, test } from "bun:test";

import { Effect } from "effect";

import { estimateDirectVideo } from "@/entrypoints/background/platforms/generic";

import { effectTest } from "../effectTest";
import { stubFetch } from "../fetchStub";

const VIDEO_URL = "https://cdn.example.com/clips/sample.mp4";

describe("estimateDirectVideo", () => {
    test(
        "estimates direct video size from HEAD Content-Length with credentials and computes rate only when duration is known",
        effectTest(function* () {
            const seenCredentials: Array<RequestCredentials | undefined> = [];
            stubFetch((_input, init) => {
                seenCredentials.push(init?.credentials);
                return new Response(null, {
                    status: 200,
                    headers: { "content-length": "24000000" },
                });
            });

            const withDuration = yield* estimateDirectVideo(
                {
                    kind: "direct",
                    url: VIDEO_URL,
                    durationSeconds: 120,
                    videoHeight: 1080,
                },
                { title: "Product Demo" },
            );

            expect(withDuration).toEqual({
                platform: "generic",
                contentType: "vod",
                title: "Product Demo",
                durationSeconds: 120,
                formats: [
                    {
                        kind: "vod",
                        resolution: 1080,
                        sizeBytes: 24_000_000,
                        sizePerSecondBytes: 200_000,
                    },
                ],
            });

            const withoutDuration = yield* estimateDirectVideo({ kind: "direct", url: VIDEO_URL });

            expect(withoutDuration).toEqual({
                platform: "generic",
                contentType: "vod",
                durationSeconds: 0,
                formats: [
                    {
                        kind: "vod",
                        resolution: 0,
                        sizeBytes: 24_000_000,
                        sizePerSecondBytes: 0,
                    },
                ],
            });
            expect(seenCredentials).toEqual(["include", "include"]);
        }),
    );

    test(
        "falls back to 206 Content-Range GET when HEAD is rejected",
        effectTest(function* () {
            stubFetch((_input, init) => {
                if (init?.method === "HEAD") {
                    return new Response(null, { status: 405 });
                }
                expect(init?.credentials).toBe("include");
                return new Response("x", {
                    status: 206,
                    headers: { "content-range": "bytes 0-0/18000000" },
                });
            });

            const fromRange = yield* estimateDirectVideo({
                kind: "direct",
                url: VIDEO_URL,
                durationSeconds: 60,
                videoHeight: 720,
            });

            expect(fromRange.formats[0]?.sizeBytes).toBe(18_000_000);
        }),
    );

    test(
        "throws MediaEstimateError no_formats when direct file size cannot be determined",
        effectTest(function* () {
            stubFetch(() => new Response(null, { status: 403 }));
            expect(
                yield* Effect.flip(estimateDirectVideo({ kind: "direct", url: VIDEO_URL })),
            ).toMatchObject({ name: "MediaEstimateError", code: "no_formats" });

            stubFetch(() => new Response(null, { status: 200 }));
            expect(
                yield* Effect.flip(estimateDirectVideo({ kind: "direct", url: VIDEO_URL })),
            ).toMatchObject({ name: "MediaEstimateError", code: "no_formats" });
        }),
    );
});
