import { expect, type Page } from "@playwright/test";

import { formatSiBytes } from "../../cli/shared";
import { applySeed, inspectDb } from "../../seed";
import { InconclusiveError, type LiveCheck, type LiveCheckContext } from "../types";

const VDO_NINJA_ORIGIN = "https://vdo.ninja";
const STREAM_WARMUP_MS = 3_500;
const STEADY_STATE_SAMPLE_MS = 9_000;
const FLUSH_SYNC_TIMEOUT_MS = 6_000;
const MIN_RTC_DELTA_BYTES = 50_000;
const MIN_ACCURACY_RATIO = 0.85;
const MAX_ACCURACY_RATIO = 1.15;

const FAKE_MEDIA_ARGS = [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    "--autoplay-policy=no-user-gesture-required",
] as const;

const RTC_GROUND_TRUTH_INIT_SCRIPT = `
(() => {
    const Orig = window.RTCPeerConnection;
    if (typeof Orig !== "function") return;
    const pcs = [];
    window.tsGroundTruthPcs = pcs;
    const Wrapped = function(...args) {
        const pc = new Orig(...args);
        pcs.push(pc);
        return pc;
    };
    Wrapped.prototype = Orig.prototype;
    Object.setPrototypeOf(Wrapped, Orig);
    window.RTCPeerConnection = Wrapped;
})();
`;

interface TabRtcSnapshot {
    pcCount: number;
    states: string[];
    transportBytes: number;
}

async function readTabRtcSnapshot(page: Page): Promise<TabRtcSnapshot> {
    return await page.evaluate(async () => {
        const win = window as unknown as {
            tsGroundTruthPcs?: RTCPeerConnection[];
        };
        const pcs = win.tsGroundTruthPcs ?? [];
        const states: string[] = [];
        let transportBytes = 0;

        for (const pc of pcs) {
            states.push(pc.connectionState || pc.iceConnectionState || "unknown");
            try {
                const stats = await pc.getStats();
                stats.forEach((report) => {
                    if (report.type === "transport") {
                        const r = report as { bytesReceived?: number; bytesSent?: number };
                        transportBytes += (r.bytesReceived ?? 0) + (r.bytesSent ?? 0);
                    }
                });
            } catch {
                // Closed peer connection.
            }
        }

        return { pcCount: pcs.length, states, transportBytes };
    });
}

async function runUsageWebRtcCheck(ctx: LiveCheckContext): Promise<{ detail: string }> {
    const streamId = `tslive${Math.random().toString(36).slice(2, 10)}`;

    await applySeed(ctx.serviceWorker, "empty");
    await ctx.serviceWorker.evaluate(async () => {
        await chrome.action.setBadgeText({ text: "" });
    });

    let pubPage: Page | null = null;
    let viewPage: Page | null = null;

    try {
        pubPage = await ctx.context.newPage();
        viewPage = await ctx.context.newPage();
        await Promise.all([
            pubPage.addInitScript(RTC_GROUND_TRUTH_INIT_SCRIPT),
            viewPage.addInitScript(RTC_GROUND_TRUTH_INIT_SCRIPT),
        ]);

        try {
            await Promise.all([
                pubPage.goto(`${VDO_NINJA_ORIGIN}/?push=${streamId}&autostart&webcam&quality=1`, {
                    waitUntil: "domcontentloaded",
                    timeout: ctx.timeoutMs,
                }),
                viewPage.goto(`${VDO_NINJA_ORIGIN}/?view=${streamId}&autoplay&muted`, {
                    waitUntil: "domcontentloaded",
                    timeout: ctx.timeoutMs,
                }),
            ]);
        } catch (err) {
            throw new InconclusiveError(
                `Unable to reach ${VDO_NINJA_ORIGIN}: ${err instanceof Error ? err.message : String(err)}`,
            );
        }

        let publisherStates: string[] = [];
        let viewerStates: string[] = [];
        try {
            await expect
                .poll(
                    async () => {
                        const [pubSnap, viewSnap] = await Promise.all([
                            readTabRtcSnapshot(pubPage!),
                            readTabRtcSnapshot(viewPage!),
                        ]);
                        publisherStates = pubSnap.states;
                        viewerStates = viewSnap.states;
                        return (
                            pubSnap.states.includes("connected") &&
                            viewSnap.states.includes("connected") &&
                            pubSnap.transportBytes > 0 &&
                            viewSnap.transportBytes > 0
                        );
                    },
                    { timeout: ctx.timeoutMs, intervals: [500] },
                )
                .toBe(true);
        } catch {
            throw new InconclusiveError(
                `VDO.Ninja WebRTC stream did not connect before timeout (publisher=${JSON.stringify(publisherStates)}, viewer=${JSON.stringify(viewerStates)}).`,
            );
        }

        // Let initial page/signaling load settle, then align both endpoints to IndexedDB
        // flush boundaries so the 3s PageUsageObserver flush cadence does not alias the window.
        await Bun.sleep(STREAM_WARMUP_MS);

        const waitForNextUsageFlush = async (prevTotal: number): Promise<number> => {
            let current = prevTotal;
            let readErr: unknown;
            try {
                await expect
                    .poll(
                        async () => {
                            try {
                                const db = await inspectDb(ctx.serviceWorker);
                                readErr = undefined;
                                current = db.todayUsage[VDO_NINJA_ORIGIN] ?? 0;
                                return current;
                            } catch (err) {
                                readErr = err;
                                throw err;
                            }
                        },
                        { timeout: FLUSH_SYNC_TIMEOUT_MS, intervals: [100] },
                    )
                    .toBeGreaterThan(prevTotal);
            } catch {
                if (readErr) throw readErr;
            }
            return current;
        };

        const initialDb = await inspectDb(ctx.serviceWorker);
        const tsBefore = await waitForNextUsageFlush(initialDb.todayUsage[VDO_NINJA_ORIGIN] ?? 0);
        const [pubBefore, viewBefore] = await Promise.all([
            readTabRtcSnapshot(pubPage),
            readTabRtcSnapshot(viewPage),
        ]);

        await Bun.sleep(STEADY_STATE_SAMPLE_MS);

        const preEndDb = await inspectDb(ctx.serviceWorker);
        const tubeSizeTotalBytes = await waitForNextUsageFlush(
            preEndDb.todayUsage[VDO_NINJA_ORIGIN] ?? tsBefore,
        );
        const [pubAfter, viewAfter, badgeText] = await Promise.all([
            readTabRtcSnapshot(pubPage),
            readTabRtcSnapshot(viewPage),
            ctx.serviceWorker.evaluate(async () => await chrome.action.getBadgeText({})),
        ]);

        const tubeSizeDeltaBytes = tubeSizeTotalBytes - tsBefore;
        const rtcTransportDeltaBytes =
            pubAfter.transportBytes -
            pubBefore.transportBytes +
            (viewAfter.transportBytes - viewBefore.transportBytes);

        if (rtcTransportDeltaBytes < MIN_RTC_DELTA_BYTES) {
            throw new InconclusiveError(
                `Remote WebRTC transport stalled during steady-state window (${rtcTransportDeltaBytes} B < ${MIN_RTC_DELTA_BYTES} B).`,
            );
        }

        const ratio = Number((tubeSizeDeltaBytes / rtcTransportDeltaBytes).toFixed(3));
        const failures: string[] = [];
        if (tubeSizeDeltaBytes <= 0) {
            failures.push(
                `Expected positive TubeSize delta for ${VDO_NINJA_ORIGIN}, got ${tubeSizeDeltaBytes}`,
            );
        } else if (ratio < MIN_ACCURACY_RATIO || ratio > MAX_ACCURACY_RATIO) {
            failures.push(
                `TubeSize/RTCTransport ratio ${ratio} outside expected range [${MIN_ACCURACY_RATIO}, ${MAX_ACCURACY_RATIO}]`,
            );
        }
        if (!badgeText.trim()) {
            failures.push("Expected non-empty toolbar badge text");
        }
        if (failures.length > 0) {
            throw new Error(failures.join("; "));
        }

        return {
            detail: `RTCTransport +${formatSiBytes(rtcTransportDeltaBytes)}, TubeSize +${formatSiBytes(tubeSizeDeltaBytes)} (${(ratio * 100).toFixed(1)}%, total ${formatSiBytes(tubeSizeTotalBytes)}, badge "${badgeText}", stream ${streamId})`,
        };
    } finally {
        await Promise.allSettled([
            pubPage ? pubPage.close() : Promise.resolve(),
            viewPage ? viewPage.close() : Promise.resolve(),
        ]);
    }
}

export const USAGE_CHECKS: readonly LiveCheck[] = [
    {
        name: "usage-webrtc",
        kind: "webrtc",
        url: VDO_NINJA_ORIGIN,
        extraArgs: FAKE_MEDIA_ARGS,
        run: runUsageWebRtcCheck,
    },
];
