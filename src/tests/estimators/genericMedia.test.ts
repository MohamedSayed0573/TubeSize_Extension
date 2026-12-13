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

    test("reuses observed Content-Range totals for video and audio without issuing network probes", async () => {
        let fetchCount = 0;
        stubFetch(() => {
            fetchCount++;
            return new Response(null, { status: 500 });
        });

        const estimate = await estimateDirectVideo({
            kind: "direct",
            url: VIDEO_URL,
            durationSeconds: 100,
            videoHeight: 1080,
            sizeBytes: 20_000_000,
            audio: {
                url: "https://cdn.example.com/clips/sample-audio.m4a",
                sizeBytes: 1_600_000,
            },
        });

        expect(fetchCount).toBe(0);
        expect(estimate).toEqual({
            platform: "generic",
            contentType: "vod",
            durationSeconds: 100,
            formats: [
                {
                    kind: "vod",
                    resolution: 1080,
                    sizeBytes: 20_000_000,
                    sizePerSecondBytes: 200_000,
                },
            ],
            audio: {
                formatId: 0,
                sizeBytes: 1_600_000,
                bytesPerSecond: 16_000,
                bitrate: 128_000,
                itags: [],
            },
        });
    });

    test("probes paired audio when audio.sizeBytes is absent and omits audio if audio probe fails", async () => {
        const AUDIO_URL = "https://cdn.example.com/clips/audio.m4a";
        const probedUrls: string[] = [];
        stubFetch((input) => {
            const url = typeof input === "string" ? input : input.href;
            probedUrls.push(url);
            if (url === AUDIO_URL) {
                return new Response(null, {
                    status: 200,
                    headers: { "content-length": "2000000" },
                });
            }
            return new Response(null, {
                status: 200,
                headers: { "content-length": "15000000" },
            });
        });

        const withProbedAudio = await estimateDirectVideo({
            kind: "direct",
            url: VIDEO_URL,
            audio: { url: AUDIO_URL },
        });
        expect(probedUrls).toEqual([VIDEO_URL, AUDIO_URL]);
        expect(withProbedAudio.formats[0]?.sizeBytes).toBe(15_000_000);
        expect(withProbedAudio.audio).toEqual({
            formatId: 0,
            sizeBytes: 2_000_000,
            bytesPerSecond: 0,
            itags: [],
        });

        stubFetch(() => new Response(null, { status: 403 }));
        const withFailedAudio = await estimateDirectVideo({
            kind: "direct",
            url: VIDEO_URL,
            sizeBytes: 10_000_000,
            audio: { url: AUDIO_URL },
        });
        expect(withFailedAudio.formats[0]?.sizeBytes).toBe(10_000_000);
        expect(withFailedAudio.audio).toBeUndefined();
    });
});
