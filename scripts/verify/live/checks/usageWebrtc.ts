import { expect, type Frame, type Page } from "@playwright/test";

import { formatSiBytes } from "../../cli/shared";
import { applySeed, inspectDb, readTraffic, type Traffic } from "../../seed";
import { InconclusiveError, type LiveCheck, type LiveCheckContext } from "../types";

const VDO_NINJA_ORIGIN = "https://vdo.ninja";
/**
 * A stand-in page that embeds the viewer. TubeSize counts a frame under the tab's own site, which
 * keeps what the viewer receives apart from what the publisher sends.
 */
const VIEWER_ORIGIN = "https://viewer.mock.invalid";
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
    states: string[];
    transport: Traffic;
}

async function readFrameRtcSnapshot(frame: Frame): Promise<TabRtcSnapshot> {
    return await frame.evaluate(async () => {
        const win = window as unknown as {
            tsGroundTruthPcs?: RTCPeerConnection[];
        };
        const pcs = win.tsGroundTruthPcs ?? [];
        const states: string[] = [];
        const transport = { downloaded: 0, uploaded: 0 };

        for (const pc of pcs) {
            states.push(pc.connectionState || pc.iceConnectionState || "unknown");
            const stats = await pc.getStats().catch(() => new Map());
            stats.forEach((report) => {
                if (report.type === "transport") {
                    const r = report as { bytesReceived?: number; bytesSent?: number };
                    transport.downloaded += r.bytesReceived ?? 0;
                    transport.uploaded += r.bytesSent ?? 0;
                }
            });
        }

        return { states, transport };
    });
}

/** Adds up the tab's own page and the frames in it. */
async function readTabRtcSnapshot(page: Page): Promise<TabRtcSnapshot> {
    const snapshots = await Promise.all(page.frames().map(readFrameRtcSnapshot));
    return {
        states: snapshots.flatMap(({ states }) => states),
        transport: {
            downloaded: snapshots.reduce((sum, { transport }) => sum + transport.downloaded, 0),
            uploaded: snapshots.reduce((sum, { transport }) => sum + transport.uploaded, 0),
        },
    };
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

        await viewPage.route(`${VIEWER_ORIGIN}/`, (route) =>
            route.fulfill({
                contentType: "text/html",
                body: `<!doctype html><title>Viewer</title><iframe allow="autoplay" width="640" height="360" src="${VDO_NINJA_ORIGIN}/?view=${streamId}&autoplay&muted"></iframe>`,
            }),
        );

        try {
            await Promise.all([
                pubPage.goto(`${VDO_NINJA_ORIGIN}/?push=${streamId}&autostart&webcam&quality=1`, {
                    waitUntil: "domcontentloaded",
                    timeout: ctx.timeoutMs,
                }),
                viewPage.goto(VIEWER_ORIGIN, {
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
                            pubSnap.transport.uploaded > 0 &&
                            viewSnap.transport.downloaded > 0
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

        await Bun.sleep(STREAM_WARMUP_MS);

        // Each tab reports on its own timer, so each is measured between two of its own flushes.
        const readAtNextFlush = async (tab: Page, origin: string, direction: keyof Traffic) => {
            const readCounted = async () =>
                readTraffic(await inspectDb(ctx.serviceWorker), origin)[direction];
            const previous = await readCounted();
            let counted = previous;
            let readErr: unknown;
            try {
                await expect
                    .poll(
                        async () => {
                            try {
                                counted = await readCounted();
                                readErr = undefined;
                                return counted;
                            } catch (err) {
                                readErr = err;
                                throw err;
                            }
                        },
                        { timeout: FLUSH_SYNC_TIMEOUT_MS, intervals: [100] },
                    )
                    .toBeGreaterThan(previous);
            } catch {
                if (readErr) throw readErr;
            }
            const { transport } = await readTabRtcSnapshot(tab);
            return { counted, transport: transport[direction] };
        };

        const measure = async (tab: Page, origin: string, direction: keyof Traffic) => {
            const before = await readAtNextFlush(tab, origin, direction);
            await Bun.sleep(STEADY_STATE_SAMPLE_MS);
            const after = await readAtNextFlush(tab, origin, direction);
            return {
                direction,
                countedBytes: after.counted - before.counted,
                transportBytes: after.transport - before.transport,
            };
        };

        const results = await Promise.all([
            measure(viewPage, VIEWER_ORIGIN, "downloaded"),
            measure(pubPage, VDO_NINJA_ORIGIN, "uploaded"),
        ]);
        const badgeText = await ctx.serviceWorker.evaluate(
            async () => await chrome.action.getBadgeText({}),
        );

        const failures: string[] = [];
        const details: string[] = [];
        for (const { direction, countedBytes, transportBytes } of results) {
            if (transportBytes < MIN_RTC_DELTA_BYTES) {
                throw new InconclusiveError(
                    `Remote WebRTC transport stalled during steady-state window (${direction} ${transportBytes} B < ${MIN_RTC_DELTA_BYTES} B).`,
                );
            }
            const ratio = Number((countedBytes / transportBytes).toFixed(3));
            if (ratio < MIN_ACCURACY_RATIO || ratio > MAX_ACCURACY_RATIO) {
                failures.push(
                    `${direction}: TubeSize/RTCTransport ratio ${ratio} (${countedBytes} B / ${transportBytes} B) outside expected range [${MIN_ACCURACY_RATIO}, ${MAX_ACCURACY_RATIO}]`,
                );
            }
            details.push(
                `${direction}: RTCTransport +${formatSiBytes(transportBytes)}, TubeSize +${formatSiBytes(countedBytes)} (${(ratio * 100).toFixed(1)}%)`,
            );
        }
        if (!badgeText.trim()) {
            failures.push("Expected non-empty toolbar badge text");
        }
        if (failures.length > 0) {
            throw new Error(failures.join("; "));
        }

        return { detail: `${details.join("; ")}, badge "${badgeText}", stream ${streamId}` };
    } finally {
        await Promise.allSettled([
            pubPage ? pubPage.close() : Promise.resolve(),
            viewPage ? viewPage.close() : Promise.resolve(),
        ]);
    }
}

export const usageWebrtc: LiveCheck = {
    name: "usage-webrtc",
    url: VDO_NINJA_ORIGIN,
    extraArgs: FAKE_MEDIA_ARGS,
    run: runUsageWebRtcCheck,
};
