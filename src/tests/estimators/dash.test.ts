import { describe, expect, test } from "bun:test";

import { Effect } from "effect";

import { estimateGenericDash } from "@/entrypoints/background/media/dash";

import { effectTest } from "../effectTest";
import { stubFetch } from "../fetchStub";

const MANIFEST_URL = "https://cdn.example.com/video/manifest.mpd";

describe("estimateGenericDash", () => {
    test(
        "fetches the manifest with credentials and applies the page's title and duration",
        effectTest(function* () {
            const fetchSpy = stubFetch(
                () =>
                    new Response(
                        `<MPD type="static"><Period><AdaptationSet mimeType="video/mp4"><Representation height="480" bandwidth="1600000" /></AdaptationSet></Period></MPD>`,
                    ),
            );

            const estimate = yield* estimateGenericDash(MANIFEST_URL, {
                title: "DASH Clip",
                durationSeconds: 60,
            });

            expect(fetchSpy.mock.calls[0]?.[1]?.credentials).toBe("include");
            expect(estimate).toEqual({
                platform: "generic",
                contentType: "vod",
                title: "DASH Clip",
                durationSeconds: 60,
                formats: [
                    {
                        kind: "vod",
                        resolution: 480,
                        sizePerSecondBytes: 200_000,
                        sizeBytes: 12_000_000,
                    },
                ],
            });
        }),
    );

    test(
        "fails with no_formats when the response is not a manifest",
        effectTest(function* () {
            stubFetch(() => new Response("<html />"));

            expect(yield* Effect.flip(estimateGenericDash(MANIFEST_URL))).toMatchObject({
                code: "no_formats",
            });
        }),
    );
});
