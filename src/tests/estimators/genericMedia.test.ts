import { describe, expect, test } from "bun:test";

import { estimateDirectVideo } from "@/entrypoints/background/platforms/generic";

import { stubFetch } from "../fetchStub";

const VIDEO_URL = "https://cdn.example.com/clips/sample.mp4";

describe("estimateDirectVideo", () => {
    test("estimates direct video size from Range GET 200 Content-Length with credentials and computes rate only when duration is known", async () => {
        const seenRequests: Array<{
            method?: string;
            range?: string;
            credentials?: RequestCredentials;
        }> = [];
        stubFetch((_input, init) => {
            const headers = new Headers(init?.headers);
            seenRequests.push({
                method: init?.method,
                range: headers.get("range") ?? undefined,
                credentials: init?.credentials,
            });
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
        expect(seenRequests).toEqual([
            { method: "GET", range: "bytes=0-0", credentials: "include" },
            { method: "GET", range: "bytes=0-0", credentials: "include" },
        ]);
    });

    test("estimates direct video size from 206 Content-Range GET", async () => {
        stubFetch((_input, init) => {
            expect(init?.method).toBe("GET");
            expect(new Headers(init?.headers).get("range")).toBe("bytes=0-0");
            expect(init?.credentials).toBe("include");
            return new Response("x", {
                status: 206,
                headers: {
                    "content-length": "1",
                    "content-range": "bytes 0-0/18000000",
                },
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

    test("reuses observed total size without issuing network probes", async () => {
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
            sizeBytes: 21_600_000,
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
                    sizeBytes: 21_600_000,
                    sizePerSecondBytes: 216_000,
                },
            ],
        });
    });
});
