import { describe, expect, test } from "bun:test";

import { estimateDirectVideo } from "@/entrypoints/background/platforms/generic";

import { stubFetch } from "../fetchStub";

const VIDEO_URL = "https://cdn.example.com/clips/sample.mp4";

describe("estimateDirectVideo", () => {
    test("estimates direct video size from HEAD Content-Length with credentials and computes rate only when duration is known", async () => {
        const seenCredentials: Array<RequestCredentials | undefined> = [];
        stubFetch((_input, init) => {
            seenCredentials.push(init?.credentials);
            return new Response(null, {
                status: 200,
                headers: { "content-length": "24000000" },
            });
        });

        const withDuration = await estimateDirectVideo(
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

        const withoutDuration = await estimateDirectVideo({ kind: "direct", url: VIDEO_URL });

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
    });

    test("falls back to 206 Content-Range GET when HEAD is rejected", async () => {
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

        const fromRange = await estimateDirectVideo({
            kind: "direct",
            url: VIDEO_URL,
            durationSeconds: 60,
            videoHeight: 720,
        });

        expect(fromRange.formats[0]?.sizeBytes).toBe(18_000_000);
    });

    test("sums a separate audio track for progressive MSE media", async () => {
        const audioUrl = "https://cdn.example.com/clips/sample-audio.mp4";
        const sizes = new Map([
            [VIDEO_URL, 34_488_563],
            [audioUrl, 7_148_154],
        ]);
        stubFetch((input) => {
            const size = sizes.get(String(input));
            return size === undefined
                ? new Response(null, { status: 404 })
                : new Response(null, {
                      status: 200,
                      headers: { "content-length": String(size) },
                  });
        });

        const estimate = await estimateDirectVideo({
            kind: "direct",
            url: VIDEO_URL,
            additionalUrls: [audioUrl],
            durationSeconds: 1051,
            videoHeight: 720,
        });

        expect(estimate.formats[0]).toMatchObject({
            resolution: 720,
            sizeBytes: 41_636_717,
        });
        expect(estimate.durationSeconds).toBe(1051);
    });

    test("keeps the primary track when additional progressive probes fail", async () => {
        stubFetch((input) =>
            String(input) === VIDEO_URL
                ? new Response(null, {
                      status: 200,
                      headers: { "content-length": "12000000" },
                  })
                : new Response(null, { status: 403 }),
        );

        const estimate = await estimateDirectVideo({
            kind: "direct",
            url: VIDEO_URL,
            additionalUrls: ["https://cdn.example.com/clips/broken-audio.mp4"],
        });

        expect(estimate.formats[0]?.sizeBytes).toBe(12_000_000);
    });

    test("throws MediaEstimateError no_formats when direct file size cannot be determined", async () => {
        stubFetch(() => new Response(null, { status: 403 }));
        await expect(estimateDirectVideo({ kind: "direct", url: VIDEO_URL })).rejects.toMatchObject(
            { name: "MediaEstimateError", code: "no_formats" },
        );

        stubFetch(() => new Response(null, { status: 200 }));
        await expect(estimateDirectVideo({ kind: "direct", url: VIDEO_URL })).rejects.toMatchObject(
            { name: "MediaEstimateError", code: "no_formats" },
        );
    });
});
