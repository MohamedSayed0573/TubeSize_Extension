import { describe, expect, test } from "bun:test";

import { matchFrameTarget } from "../../../scripts/verify/frameMedia";
import {
    filterNetworkEntries,
    isManifestResponse,
    parsePositiveContentLength,
    summarizeNetwork,
} from "../../../scripts/verify/networkRecorder";
import {
    LocatorQuerySchema,
    MediaRequestSchema,
    type NetworkEntry,
    NetworkRequestSchema,
    SnapshotRequestSchema,
} from "../../../scripts/verify/protocol";

function makeEntry(overrides: Partial<NetworkEntry> = {}): NetworkEntry {
    return {
        url: "https://cdn.example.com/seg-1.ts",
        method: "GET",
        status: 200,
        resourceType: "fetch",
        frameUrl: "https://player.example.com/embed/1",
        fromServiceWorker: false,
        contentType: "video/mp2t",
        contentLength: 100_000,
        contentRange: null,
        contentEncoding: null,
        transferEncoding: null,
        reqRange: null,
        encodedBodySize: 100_000,
        encodedHeadersSize: 320,
        isBlobOrData: false,
        ts: 1_700_000_000_000,
        ...overrides,
    };
}

describe("verify protocol schemas", () => {
    test("LocatorQuerySchema and SnapshotRequestSchema accept optional frame", () => {
        expect(LocatorQuerySchema.parse({ role: "button", name: "Play", frame: "1" })).toEqual({
            role: "button",
            name: "Play",
            frame: "1",
            exact: false,
            nth: 0,
        });
        expect(SnapshotRequestSchema.parse({ selector: "video", frame: "player.example" })).toEqual(
            {
                selector: "video",
                frame: "player.example",
            },
        );
        expect(() => SnapshotRequestSchema.parse({ frame: "" })).toThrow();
    });

    test("MediaRequestSchema validates actions and requires time for seek", () => {
        expect(MediaRequestSchema.parse({ action: "play", muted: true })).toEqual({
            action: "play",
            nth: 0,
            muted: true,
        });
        expect(MediaRequestSchema.parse({ action: "seek", time: 42.5, frame: "embed" })).toEqual({
            action: "seek",
            frame: "embed",
            nth: 0,
            time: 42.5,
            muted: false,
        });
        expect(() => MediaRequestSchema.parse({ action: "seek" })).toThrow(/requires --time/i);
        expect(() => MediaRequestSchema.parse({ action: "seek", time: -1 })).toThrow();
        expect(() => MediaRequestSchema.parse({ action: "rewind" })).toThrow();
    });

    test("NetworkRequestSchema applies defaults and enforces limit bounds", () => {
        expect(NetworkRequestSchema.parse({})).toEqual({
            includeBlobs: false,
            manifests: false,
            clear: false,
            limit: 50,
        });
        expect(() => NetworkRequestSchema.parse({ limit: 0 })).toThrow();
        expect(() => NetworkRequestSchema.parse({ limit: 5000 })).toThrow();
    });
});

describe("matchFrameTarget", () => {
    const frames = [
        { url: "https://site.example/watch/123", name: "" },
        { url: "https://player.cdn.example/embed/abc", name: "jw-iframe" },
        { url: "https://ads.example/banner", name: "ad-slot" },
    ];

    test("matches non-negative integer index", () => {
        expect(matchFrameTarget(frames, "0")).toEqual({ frame: frames[0]!, index: 0 });
        expect(matchFrameTarget(frames, "1")).toEqual({ frame: frames[1]!, index: 1 });
    });

    test("matches case-insensitive URL or frame name substring", () => {
        expect(matchFrameTarget(frames, "PLAYER.CDN")).toEqual({ frame: frames[1]!, index: 1 });
        expect(matchFrameTarget(frames, "JW-IFRAME")).toEqual({ frame: frames[1]!, index: 1 });
        expect(matchFrameTarget(frames, "ad-slot")).toEqual({ frame: frames[2]!, index: 2 });
    });

    test("throws descriptive error listing available frames on miss or out of range", () => {
        expect(() => matchFrameTarget(frames, "9")).toThrow(/out of range.*\[0\].*\[1\].*\[2\]/);
        expect(() => matchFrameTarget(frames, "missing")).toThrow(
            /No frame matched "missing".*player\.cdn\.example/,
        );
        expect(() => matchFrameTarget(frames, "   ")).toThrow(/Empty --frame target/);
    });
});

describe("networkRecorder helpers", () => {
    test("parsePositiveContentLength accepts only positive integers", () => {
        expect(parsePositiveContentLength("12345")).toBe(12345);
        expect(parsePositiveContentLength(" 512 ")).toBe(512);
        expect(parsePositiveContentLength("0")).toBeNull();
        expect(parsePositiveContentLength("-10")).toBeNull();
        expect(parsePositiveContentLength("12.5")).toBeNull();
        expect(parsePositiveContentLength("abc")).toBeNull();
        expect(parsePositiveContentLength(undefined)).toBeNull();
    });

    test("isManifestResponse detects m3u8/mpd extensions and MIME types", () => {
        expect(isManifestResponse("https://cdn.example/master.m3u8?token=1", "text/plain")).toBe(
            true,
        );
        expect(isManifestResponse("https://cdn.example/manifest.MPD", "application/xml")).toBe(
            true,
        );
        expect(
            isManifestResponse(
                "https://cdn.example/playlist",
                "application/vnd.apple.mpegurl; charset=utf-8",
            ),
        ).toBe(true);
        expect(isManifestResponse("https://cdn.example/stream", "application/dash+xml")).toBe(true);
        expect(isManifestResponse("https://cdn.example/seg.ts", "video/mp2t")).toBe(false);
    });

    test("filterNetworkEntries filters blobs, type, substring, manifests, and limit", () => {
        const entries: NetworkEntry[] = [
            makeEntry({
                url: "https://cdn.example/master.m3u8",
                contentType: "application/vnd.apple.mpegurl",
                manifestText: "#EXTM3U\n",
            }),
            makeEntry({
                url: "blob:https://player.example/worker-1",
                isBlobOrData: true,
                resourceType: "other",
                encodedBodySize: 50_000,
            }),
            makeEntry({
                url: "https://cdn.example/seg-1.ts",
                resourceType: "xhr",
                encodedBodySize: 200_000,
            }),
            makeEntry({
                url: "https://cdn.example/seg-2.ts",
                resourceType: "xhr",
                encodedBodySize: 300_000,
            }),
        ];

        const defaultFiltered = filterNetworkEntries(entries, {
            includeBlobs: false,
            manifests: false,
            limit: 50,
        });
        expect(defaultFiltered.totalMatched).toBe(3);
        expect(defaultFiltered.entries.every((e) => !e.isBlobOrData)).toBe(true);
        expect(defaultFiltered.entries[0]?.manifestText).toBeUndefined();

        const withManifests = filterNetworkEntries(entries, {
            filter: "m3u8",
            includeBlobs: false,
            manifests: true,
            limit: 50,
        });
        expect(withManifests.entries).toHaveLength(1);
        expect(withManifests.entries[0]?.manifestText).toBe("#EXTM3U\n");

        const limitedXhr = filterNetworkEntries(entries, {
            type: "xhr",
            includeBlobs: false,
            manifests: false,
            limit: 1,
        });
        expect(limitedXhr.totalMatched).toBe(2);
        expect(limitedXhr.entries).toHaveLength(1);
        expect(limitedXhr.entries[0]?.url).toBe("https://cdn.example/seg-2.ts");

        const withBlobs = filterNetworkEntries(entries, {
            includeBlobs: true,
            manifests: false,
            limit: 50,
        });
        expect(withBlobs.totalMatched).toBe(4);
    });

    test("summarizeNetwork reconciles wire bytes, missing Content-Length, blobs, and DB total", () => {
        const entries: NetworkEntry[] = [
            makeEntry({
                url: "https://cdn.example/seg-cl.ts",
                contentLength: 500_000,
                encodedBodySize: 500_000,
                encodedHeadersSize: 300,
            }),
            makeEntry({
                url: "https://cdn.example/chunked-small.css",
                contentType: "text/css",
                contentLength: null,
                transferEncoding: "chunked",
                encodedBodySize: 50_000,
                encodedHeadersSize: 200,
            }),
            makeEntry({
                url: "https://cdn.example/chunked-big.css",
                contentType: "text/css",
                contentLength: null,
                transferEncoding: "chunked",
                encodedBodySize: 450_000,
                encodedHeadersSize: 250,
            }),
            makeEntry({
                url: "blob:https://player.example/123",
                isBlobOrData: true,
                contentLength: null,
                encodedBodySize: 2_000_000,
                encodedHeadersSize: 0,
            }),
        ];

        const summary = summarizeNetwork(entries, 950_000, { "https://site.example": 950_000 });
        expect(summary.totalRecorded).toBe(4);
        expect(summary.wireCount).toBe(3);
        expect(summary.wireContentLengthSum).toBe(500_000);
        expect(summary.wireWithoutContentLengthCount).toBe(2);
        expect(summary.wireWithoutContentLengthBytes).toBe(500_000);
        expect(summary.wireEncodedBodyTotal).toBe(1_000_000);
        expect(summary.wireEncodedHeadersTotal).toBe(750);
        expect(summary.blobOrDataCount).toBe(1);
        expect(summary.blobOrDataBytes).toBe(2_000_000);
        expect(summary.dbTotalBytes).toBe(950_000);
        expect(summary.coveragePct).toBe(95);
        expect(summary.topWithoutContentLength.map((e) => e.url)).toEqual([
            "https://cdn.example/chunked-big.css",
            "https://cdn.example/chunked-small.css",
        ]);

        const emptySummary = summarizeNetwork([], 0, {});
        expect(emptySummary.coveragePct).toBeNull();
    });
});
