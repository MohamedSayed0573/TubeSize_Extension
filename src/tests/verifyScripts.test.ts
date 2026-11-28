import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createServer, type Socket } from "node:net";
import { runInThisContext } from "node:vm";

import CONFIG from "@lib/constants";
import {
    DB_IDB_VERSION,
    DB_NAME,
    DB_SCHEMA_VERSION,
    DB_STORE_NAMES,
    DB_STORES,
} from "@lib/dbSchema";
import { toOrigin } from "@lib/domain";
import { toVideoKey } from "@lib/platformUrl";

import {
    addSiteUsage,
    addVideoMetadata,
    addWatchHistory,
    clearDatabaseData,
    commitDownloadProgress,
    getAllSiteUsage,
    getAllWatchHistory,
    getDownloadCheckpoints,
    getVideoMetadataByVideoKey,
} from "@/db";

import {
    inspectUiReadiness,
    MEDIA_CACHE_PREFIXES,
    type RuntimeIssue,
    type UiReadinessResult,
    withManagedSession,
} from "../../scripts/verify/browser";
import { FirefoxRdpClient, recordRdpResourceIssues } from "../../scripts/verify/firefox/rdp";
import {
    parseDashManifestGroundTruth,
    parseHlsMasterBandwidths,
} from "../../scripts/verify/live/estimation/groundTruth";
import { parsePopupFormatRows } from "../../scripts/verify/live/estimation/popup";

function openExistingTubeSizeIdb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME);
        req.addEventListener("success", () => resolve(req.result), { once: true });
        req.addEventListener("error", () => reject(req.error), { once: true });
    });
}

function countObjectStoreRows(db: IDBDatabase, storeName: string): Promise<number> {
    return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, "readonly");
        const req = tx.objectStore(storeName).count();
        req.addEventListener("success", () => resolve(req.result), { once: true });
        req.addEventListener("error", () => reject(req.error), { once: true });
    });
}

function encodeRdpPacket(packet: Record<string, unknown>): Buffer {
    const payload = Buffer.from(JSON.stringify(packet), "utf8");
    const header = Buffer.from(`${payload.length}:`, "ascii");
    return Buffer.concat([header, payload]);
}

function createRdpFrameReader(
    onPacket: (packet: Record<string, unknown>) => void,
): (chunk: Buffer) => void {
    let buf = Buffer.alloc(0);
    return (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        while (true) {
            const colon = buf.indexOf(0x3a);
            if (colon === -1) break;
            const len = Number(buf.subarray(0, colon).toString("ascii"));
            if (!Number.isFinite(len) || len < 0 || buf.length < colon + 1 + len) break;
            const raw = buf.subarray(colon + 1, colon + 1 + len).toString("utf8");
            buf = buf.subarray(colon + 1 + len);
            onPacket(JSON.parse(raw) as Record<string, unknown>);
        }
    };
}

async function withMockRdpServer(
    handler: (socket: Socket, packet: Record<string, unknown>) => void | Promise<void>,
    run: (port: number) => Promise<void>,
): Promise<void> {
    const activeSockets = new Set<Socket>();
    const server = createServer((socket) => {
        socket.setNoDelay(true);
        activeSockets.add(socket);
        socket.on("close", () => {
            activeSockets.delete(socket);
        });
        socket.write(encodeRdpPacket({ from: "root", applicationType: "browser" }));
        const readFrames = createRdpFrameReader((packet) => {
            void handler(socket, packet);
        });
        socket.on("data", readFrames);
    });

    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            server.off("error", reject);
            resolve();
        });
    });

    try {
        const addr = server.address();
        if (!addr || typeof addr === "string") {
            throw new Error("Expected TCP address from mock RDP server");
        }
        await run(addr.port);
    } finally {
        for (const socket of activeSockets) {
            socket.destroy();
        }
        await new Promise<void>((resolve) => {
            server.close(() => resolve());
        });
    }
}

function runStandaloneInspectUiReadiness(): UiReadinessResult {
    return runInThisContext(`(${inspectUiReadiness.toString()})()`) as UiReadinessResult;
}

describe("DB schema & media cache constants", () => {
    beforeEach(async () => {
        await clearDatabaseData();
    });

    test("DB_NAME, DB_IDB_VERSION, and DB_STORE_NAMES match the canonical Dexie schema", () => {
        expect(DB_NAME).toBe("TubeSize");
        expect(DB_IDB_VERSION).toBe(DB_SCHEMA_VERSION * 10);
        expect(DB_STORE_NAMES).toEqual([
            "siteUsage",
            "watchHistory",
            "videoMetaData",
            "downloadCheckpoints",
        ]);
        expect(Object.keys(DB_STORES)).toEqual([...DB_STORE_NAMES]);
    });

    test("clearDatabaseData clears rows across every store in DB_STORE_NAMES", async () => {
        const ytOrigin = toOrigin("https://www.youtube.com");
        if (!ytOrigin) throw new Error("Expected valid YouTube origin");
        const ytKey = toVideoKey("youtube", "dQw4w9WgXcQ");

        await addSiteUsage({ [ytOrigin]: 12_345 });
        await addWatchHistory({ [ytKey]: 6_789 });
        await addVideoMetadata({
            type: "youtube",
            mediaId: "dQw4w9WgXcQ",
            title: "Test Video",
            channelName: "Channel",
            channelUrl: "https://www.youtube.com/@channel",
            thumbnailUrl: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
        });
        await commitDownloadProgress({
            usage: {},
            upserts: [
                {
                    id: 1,
                    startTime: "2026-11-28T00:00:00.000Z",
                    bytesReceived: 4_096,
                },
            ],
            deletes: [],
        });

        const seededDb = await openExistingTubeSizeIdb();
        try {
            expect(seededDb.version).toBe(DB_IDB_VERSION);
            expect(Array.from(seededDb.objectStoreNames).toSorted()).toEqual(
                [...DB_STORE_NAMES].toSorted(),
            );
            for (const storeName of DB_STORE_NAMES) {
                expect(await countObjectStoreRows(seededDb, storeName)).toBeGreaterThan(0);
            }
        } finally {
            seededDb.close();
        }

        await clearDatabaseData();

        expect(await getAllSiteUsage()).toEqual([]);
        expect(await getAllWatchHistory()).toEqual([]);
        expect(await getVideoMetadataByVideoKey(ytKey)).toBeUndefined();
        expect(await getDownloadCheckpoints()).toEqual([]);

        const clearedDb = await openExistingTubeSizeIdb();
        try {
            for (const storeName of DB_STORE_NAMES) {
                expect(await countObjectStoreRows(clearedDb, storeName)).toBe(0);
            }
        } finally {
            clearedDb.close();
        }
    });

    test("MEDIA_CACHE_PREFIXES covers every CONFIG.PLATFORMS entry plus generic:", () => {
        for (const platform of CONFIG.PLATFORMS) {
            expect(MEDIA_CACHE_PREFIXES).toContain(`${platform}:`);
        }
        expect(MEDIA_CACHE_PREFIXES).toContain("generic:");
        expect(MEDIA_CACHE_PREFIXES).toEqual([
            ...CONFIG.PLATFORMS.map((platform) => `${platform}:`),
            "generic:",
        ]);
    });
});

describe("FirefoxRdpClient & recordRdpResourceIssues", () => {
    test("decodes multi-byte UTF-8 length-prefixed packets split across multiple TCP writes", async () => {
        const expected = {
            from: "root",
            title: "TubeSize — 🎬 日本語テスト €𝄞",
            ok: true,
        };
        const jsonStr = JSON.stringify(expected);
        expect(Buffer.byteLength(jsonStr, "utf8")).toBeGreaterThan(jsonStr.length);
        const wire = encodeRdpPacket(expected);

        await withMockRdpServer(
            async (socket, packet) => {
                if (packet.type !== "echoUtf8") return;
                for (let offset = 0; offset < wire.length; offset += 3) {
                    const chunk = wire.subarray(offset, offset + 3);
                    await new Promise<void>((resolve, reject) => {
                        socket.write(chunk, (err) => (err ? reject(err) : resolve()));
                    });
                    await Bun.sleep(1);
                }
            },
            async (port) => {
                const client = await FirefoxRdpClient.connect(port);
                try {
                    const reply = await client.request({ to: "root", type: "echoUtf8" });
                    expect(reply).toEqual(expected);
                } finally {
                    client.close();
                }
            },
        );
    });

    test("evalJson handles resultID ack and evaluationResult coalesced in a single TCP chunk", async () => {
        let receivedPacket: Record<string, unknown> | undefined;

        await withMockRdpServer(
            (socket, packet) => {
                if (packet.to !== "console-1" || packet.type !== "evaluateJSAsync") return;
                receivedPacket = packet;
                const ack = encodeRdpPacket({ from: "console-1", resultID: "eval-same-chunk" });
                const result = encodeRdpPacket({
                    from: "console-1",
                    type: "evaluationResult",
                    resultID: "eval-same-chunk",
                    result: JSON.stringify({ ready: true, count: 42 }),
                });
                socket.write(Buffer.concat([ack, result]));
            },
            async (port) => {
                const client = await FirefoxRdpClient.connect(port);
                try {
                    const out = await client.evalJson<{ ready: boolean; count: number }>(
                        "console-1",
                        "({ ready: true, count: 42 })",
                    );
                    expect(out).toEqual({ ready: true, count: 42 });
                    expect(receivedPacket?.mapped).toEqual({ await: true });
                    expect(typeof receivedPacket?.text).toBe("string");
                } finally {
                    client.close();
                }
            },
        );
    });

    test("evalJson unwraps longString results via substring actor request", async () => {
        const largePayload = {
            text: "ä".repeat(6_000),
            items: [1, 2, 3, 4],
        };
        const serialized = JSON.stringify(largePayload);
        let substringRequest: Record<string, unknown> | undefined;

        await withMockRdpServer(
            (socket, packet) => {
                if (packet.to === "console-2" && packet.type === "evaluateJSAsync") {
                    const ack = encodeRdpPacket({ from: "console-2", resultID: "eval-long" });
                    const result = encodeRdpPacket({
                        from: "console-2",
                        type: "evaluationResult",
                        resultID: "eval-long",
                        result: {
                            type: "longString",
                            actor: "longstr-actor-1",
                            length: serialized.length,
                        },
                    });
                    socket.write(Buffer.concat([ack, result]));
                    return;
                }
                if (packet.to === "longstr-actor-1" && packet.type === "substring") {
                    substringRequest = packet;
                    socket.write(
                        encodeRdpPacket({
                            from: "longstr-actor-1",
                            substring: serialized,
                        }),
                    );
                }
            },
            async (port) => {
                const client = await FirefoxRdpClient.connect(port);
                try {
                    const out = await client.evalJson<typeof largePayload>(
                        "console-2",
                        "buildLargePayload()",
                    );
                    expect(out).toEqual(largePayload);
                    expect(substringRequest).toEqual({
                        to: "longstr-actor-1",
                        type: "substring",
                        start: 0,
                        end: serialized.length,
                    });
                } finally {
                    client.close();
                }
            },
        );
    });

    test("recordRdpResourceIssues records real errors while ignoring Zod CSP probes", () => {
        const issues: RuntimeIssue[] = [];

        recordRdpResourceIssues({ type: "not-resources" }, issues);
        recordRdpResourceIssues(
            {
                type: "resources-available-array",
                array: [
                    [
                        "error-message",
                        [
                            {
                                pageError: {
                                    exception: true,
                                    category: "CSP",
                                    errorMessage: "EvalError: call to Function() blocked by CSP",
                                },
                            },
                            {
                                pageError: {
                                    error: true,
                                    category: "security",
                                    errorMessage:
                                        "Content-Security-Policy: The page’s settings blocked an eval probe.",
                                },
                            },
                            {
                                pageError: {
                                    error: false,
                                    exception: false,
                                    errorMessage: "Non-fatal warning",
                                },
                            },
                            {
                                pageError: {
                                    exception: true,
                                    category: "content javascript",
                                    errorMessage: "ReferenceError: missingSymbol is not defined",
                                },
                            },
                            {
                                pageError: {
                                    error: true,
                                },
                            },
                        ],
                    ],
                    [
                        "console-message",
                        [
                            { level: "warn", arguments: ["Benign warning"] },
                            { level: "log", arguments: ["Debug line"] },
                            { level: "error", arguments: ["Request failed", { status: 503 }] },
                            { level: "error", arguments: [] },
                        ],
                    ],
                ],
            },
            issues,
        );

        expect(issues).toEqual([
            {
                source: "service-worker",
                level: "exception",
                message: "ReferenceError: missingSymbol is not defined",
            },
            {
                source: "service-worker",
                level: "exception",
                message: "Uncaught Firefox extension exception",
            },
            {
                source: "service-worker",
                level: "error",
                message: 'Request failed {"status":503}',
            },
            {
                source: "service-worker",
                level: "error",
                message: "Firefox extension console.error()",
            },
        ]);
    });
});

describe("Live estimation parsers", () => {
    test("parsePopupFormatRows parses VOD, live /hour + /min, and direct Video rows", () => {
        const vodText = [
            "Sample Video Title",
            "1080p Current 150.5 MB 15.05 MB/min",
            "720p 82.4 MB 8.24 MB/min",
            "480p 40 MB",
        ].join("\n");
        expect(parsePopupFormatRows(vodText)).toEqual([
            {
                resolution: 1080,
                label: "1080p",
                sizeBytes: 150_500_000,
                rateBytesPerMin: 15_050_000,
            },
            {
                resolution: 720,
                label: "720p",
                sizeBytes: 82_400_000,
                rateBytesPerMin: 8_240_000,
            },
            {
                resolution: 480,
                label: "480p",
                sizeBytes: 40_000_000,
            },
        ]);

        const liveText = [
            "Live Channel",
            "1080p Current 3.6 GB/hour 60 MB/min",
            "720p 1.8 GB/hour",
            "480p 15 MB/min",
        ].join("\n");
        expect(parsePopupFormatRows(liveText)).toEqual([
            {
                resolution: 1080,
                label: "1080p",
                sizeBytes: 0,
                rateBytesPerMin: 60_000_000,
                isLive: true,
            },
            {
                resolution: 720,
                label: "720p",
                sizeBytes: 0,
                rateBytesPerMin: 30_000_000,
                isLive: true,
            },
            {
                resolution: 480,
                label: "480p",
                sizeBytes: 0,
                rateBytesPerMin: 15_000_000,
                isLive: true,
            },
        ]);

        expect(parsePopupFormatRows("Direct Clip\nVideo 24.5 MB")).toEqual([
            {
                resolution: 0,
                label: "Video",
                sizeBytes: 24_500_000,
            },
        ]);
    });

    test("parsePopupFormatRows returns [] for an error-card popup with usage-card bytes", () => {
        const errorCardPopup = [
            "TubeSize",
            "Total Usage Today 2.39 MB",
            "Sign in required",
            "Confirm you're not a bot",
            "Retry",
        ].join("\n");

        expect(parsePopupFormatRows(errorCardPopup)).toEqual([]);
    });

    test("parseHlsMasterBandwidths prefers AVERAGE-BANDWIDTH and keeps max per resolution", () => {
        const manifest = [
            "#EXTM3U",
            "#EXT-X-STREAM-INF:BANDWIDTH=6500000,AVERAGE-BANDWIDTH=4200000,RESOLUTION=1920x1080,FRAME-RATE=60",
            "https://cdn.example.com/1080p60.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=3800000,RESOLUTION=1920x1080,FRAME-RATE=30",
            "https://cdn.example.com/1080p30.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=2100000,RESOLUTION=1280x720",
            "https://cdn.example.com/720p-a.m3u8",
            "#EXT-X-STREAM-INF:BANDWIDTH=2900000,AVERAGE-BANDWIDTH=2600000,RESOLUTION=1280x720",
            "https://cdn.example.com/720p-b.m3u8",
            '#EXT-X-STREAM-INF:BANDWIDTH=160000,CODECS="mp4a.40.2"',
            "https://cdn.example.com/audio.m3u8",
        ].join("\r\n");

        const bandwidths = parseHlsMasterBandwidths(manifest);
        expect(bandwidths.size).toBe(2);
        expect(bandwidths.get(1080)).toBe(4_200_000);
        expect(bandwidths.get(720)).toBe(2_600_000);
    });

    test("parseDashManifestGroundTruth extracts ISO duration, per-res video max, and maxAudioBandwidth", () => {
        const mpd = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" mediaPresentationDuration="PT1H2M30.5S">
  <Period>
    <AdaptationSet contentType="video" mimeType="video/mp4">
      <Representation id="v1080a" height="1080" bandwidth="3500000" />
      <Representation id="v1080b" height="1080" bandwidth="5200000" />
      <Representation id="v720" height="720" bandwidth="2400000" />
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="a1" bandwidth="128000" />
      <Representation id="a2" bandwidth="256000" />
    </AdaptationSet>
  </Period>
</MPD>`;

        const truth = parseDashManifestGroundTruth(mpd);
        expect(truth.durationSeconds).toBe(3750.5);
        expect(truth.videoBandwidthByRes.size).toBe(2);
        expect(truth.videoBandwidthByRes.get(1080)).toBe(5_200_000);
        expect(truth.videoBandwidthByRes.get(720)).toBe(2_400_000);
        expect(truth.maxAudioBandwidth).toBe(256_000);
    });
});

describe("withManagedSession & inspectUiReadiness", () => {
    afterEach(() => {
        location.hash = "";
    });

    test("withManagedSession runs LIFO cleanups and removes signal listeners on completion", async () => {
        const sigintBefore = process.listenerCount("SIGINT");
        const sigtermBefore = process.listenerCount("SIGTERM");
        const events: string[] = [];

        const result = await withManagedSession(async (ctl) => {
            expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1);
            expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1);

            ctl.registerCleanup(() => {
                events.push("cleanup-1");
            });
            await ctl.trackLaunch(
                Promise.resolve({
                    close: async () => {
                        events.push("launch-1");
                    },
                }),
            );
            ctl.registerCleanup(() => {
                events.push("cleanup-2");
            });
            await ctl.trackLaunch(
                Promise.resolve({
                    close: async () => {
                        events.push("launch-2");
                    },
                }),
            );
            return "session-ok";
        });

        expect(result).toBe("session-ok");
        expect(events).toEqual(["launch-2", "cleanup-2", "launch-1", "cleanup-1"]);
        expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
        expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
    });

    test("withManagedSession runs LIFO cleanups and removes signal listeners when body throws", async () => {
        const sigintBefore = process.listenerCount("SIGINT");
        const sigtermBefore = process.listenerCount("SIGTERM");
        const events: string[] = [];

        await expect(
            withManagedSession(async (ctl) => {
                ctl.registerCleanup(() => {
                    events.push("cleanup-1");
                });
                await ctl.trackLaunch(
                    Promise.resolve({
                        close: async () => {
                            events.push("launch-1");
                        },
                    }),
                );
                ctl.registerCleanup(() => {
                    events.push("cleanup-2-throws");
                    throw new Error("cleanup failure");
                });
                throw new Error("runner failure");
            }),
        ).rejects.toThrow("runner failure");

        expect(events).toEqual(["cleanup-2-throws", "launch-1", "cleanup-1"]);
        expect(process.listenerCount("SIGINT")).toBe(sigintBefore);
        expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore);
    });

    test("inspectUiReadiness works standalone via toString() across ready, loading, and error states", () => {
        document.documentElement.dir = "rtl";
        location.hash = "#/dashboard";
        document.body.innerHTML = `<div id="root"><h1>Dashboard</h1><p>Total Usage Today</p></div>`;

        const expectedReady: UiReadinessResult = {
            url: location.href,
            hash: "#/dashboard",
            dir: "rtl",
            heading: "Dashboard",
            textLength: "Dashboard\nTotal Usage Today".length,
            ready: true,
            hasErrorBoundary: false,
        };
        expect(runStandaloneInspectUiReadiness()).toEqual(expectedReady);
        expect(inspectUiReadiness()).toEqual(expectedReady);

        document.body.innerHTML = `<div id="root"></div>`;
        const emptyState = runStandaloneInspectUiReadiness();
        expect(emptyState.ready).toBe(false);
        expect(emptyState.textLength).toBe(0);
        expect(emptyState.hasErrorBoundary).toBe(false);

        document.body.innerHTML = `<div id="root"><h2>Loading</h2><div data-slot="skeleton"></div></div>`;
        const skeletonState = runStandaloneInspectUiReadiness();
        expect(skeletonState.ready).toBe(false);
        expect(skeletonState.hasErrorBoundary).toBe(false);

        document.body.innerHTML = `<div id="root"><p>Estimating</p><span class="animate-spin"></span></div>`;
        const spinnerState = runStandaloneInspectUiReadiness();
        expect(spinnerState.ready).toBe(false);
        expect(spinnerState.hasErrorBoundary).toBe(false);

        document.body.innerHTML = `<div id="root"><div data-error-boundary="true"><h1>Oops</h1><p>Failed</p></div></div>`;
        const errorBoundaryState = runStandaloneInspectUiReadiness();
        expect(errorBoundaryState.hasErrorBoundary).toBe(true);
        expect(errorBoundaryState.ready).toBe(true);

        document.body.innerHTML = `<div id="root"><p>⚠ Something went wrong</p></div>`;
        expect(runStandaloneInspectUiReadiness().hasErrorBoundary).toBe(true);
    });
});
