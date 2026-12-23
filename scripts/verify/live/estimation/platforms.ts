import type { Page } from "@playwright/test";

import { formatSiBytes } from "../../cli/shared";
import { InconclusiveError, type LiveCheck, type LiveCheckKind } from "../types";
import {
    discoverLiveKickGroundTruth,
    discoverLiveTwitchGroundTruth,
    fetchKickChannelBandwidths,
    fetchTwitchChannelBandwidths,
    type LiveHlsGroundTruth,
    parseYoutubePlayerGroundTruth,
    resolveYoutubeChannelLiveUrl,
    type YoutubePlayerGroundTruth,
} from "./groundTruth";
import { defineEstimationCheck, type LivePrepareResult, waitForEmbedFrame } from "./harness";
import {
    assertLiveRatesMatchMaster,
    assertRateMatchesDuration,
    assertRowsMatchYoutubePlayer,
    extractPopupTitle,
    parsePopupFormatRows,
} from "./popup";

// Run weekly by .github/workflows/live-canary.yml. Ground truth must come from a
// path the extension does not use, or breakage would hide in both.

interface LiveHlsPlatformSpec {
    name: string;
    kind: LiveCheckKind;
    platform: "Twitch" | "Kick";
    discover: () => Promise<LiveHlsGroundTruth | null>;
    fetchTiers: (channel: string) => Promise<Map<number, number> | null>;
    pageUrl: (channel: string) => string;
    /** Only for embeds, where the popup must find the player on the page. */
    waitForPlayer?: (page: Page, timeoutMs: number) => Promise<unknown>;
}

function defineLiveHlsPlatformCheck(spec: LiveHlsPlatformSpec): LiveCheck {
    let truth: LiveHlsGroundTruth | null = null;
    return defineEstimationCheck({
        name: spec.name,
        kind: spec.kind,
        async url() {
            truth = await spec.discover().catch((err: unknown) => {
                const msg = err instanceof Error ? err.message : String(err);
                throw new InconclusiveError(`${spec.platform} channel discovery failed: ${msg}`);
            });
            if (!truth) {
                throw new InconclusiveError(
                    `Could not discover a live multi-quality ${spec.platform} channel for ${spec.name}`,
                );
            }
            return spec.pageUrl(truth.channel);
        },
        async prepare(page, timeoutMs) {
            if (spec.waitForPlayer) {
                await spec.waitForPlayer(page, timeoutMs);
                await Bun.sleep(1_000);
            }
            return {
                async confirmPlayable() {
                    if (!truth) return undefined;
                    const tiers = await spec.fetchTiers(truth.channel);
                    if (!tiers?.size) return undefined;
                    return `${spec.platform}'s master playlist for ${truth.channel} still lists ${tiers.size} live tiers`;
                },
            };
        },
        async assertPopup({ popupText, mediaCacheKeys }) {
            const rows = parsePopupFormatRows(popupText).filter(
                (r) => r.resolution > 0 && r.isLive && (r.rateBytesPerMin ?? 0) > 0,
            );
            if (rows.length < 2) {
                throw new Error(
                    `Expected >=2 live quality tiers on ${spec.platform}, got ${rows.length}. Popup: ${popupText.slice(0, 260)}`,
                );
            }
            const cachePrefix = `${spec.platform.toLowerCase()}:`;
            if (mediaCacheKeys.some((key) => key.startsWith(cachePrefix))) {
                throw new Error(
                    `Live ${spec.platform} estimate should not be cached: ${JSON.stringify(mediaCacheKeys)}`,
                );
            }
            if (!truth) {
                throw new InconclusiveError(
                    `Missing ${spec.platform} master playlist ground truth`,
                );
            }
            const verifiedCount = assertLiveRatesMatchMaster(rows, truth, spec.platform);
            const top = rows[0]!;
            const topPerHour = formatSiBytes((top.rateBytesPerMin ?? 0) * 60);
            return {
                detail: `"${extractPopupTitle(popupText)}" · ${top.label} ${topPerHour}/hour (${verifiedCount} live tiers matched ${spec.platform} master playlist, uncached)`,
            };
        },
    });
}

const YOUTUBE_VOD_URL = "https://www.youtube.com/watch?v=aqz-KE-bpKQ"; // Big Buck Bunny, Blender Foundation
const YOUTUBE_24_7_LIVE_CHANNELS = [
    "https://www.youtube.com/@LofiGirl/live",
    "https://www.youtube.com/@SkyNews/live",
] as const;

async function readYoutubePlayerResponse(page: Page, timeoutMs: number): Promise<unknown> {
    const videoId = new URL(page.url()).searchParams.get("v");
    const handle = await page.waitForFunction(
        (expectedId) => {
            type PlayerResponse = { videoDetails?: { videoId?: string } };
            const initial = (window as unknown as { ytInitialPlayerResponse?: PlayerResponse })
                .ytInitialPlayerResponse;
            const player = document.querySelector("#movie_player") as unknown as {
                getPlayerResponse?: () => PlayerResponse | undefined;
            } | null;
            return (
                [initial, player?.getPlayerResponse?.()].find(
                    (r) => r?.videoDetails?.videoId === expectedId,
                ) ?? null
            );
        },
        videoId,
        { timeout: timeoutMs },
    );
    return await handle.jsonValue();
}

function defineYoutubeCheck(spec: {
    name: string;
    kind: LiveCheckKind;
    url: string | (() => Promise<string>);
    isLive: boolean;
}): LiveCheck {
    let truth: YoutubePlayerGroundTruth | null = null;
    return defineEstimationCheck({
        name: spec.name,
        kind: spec.kind,
        url: spec.url,
        // Reported only after ytInitialPlayerResponse was found and parsed.
        gatedPopupCode: "sign_in_required",
        async prepare(page, timeoutMs): Promise<LivePrepareResult> {
            // A missing player response must not hide a broken popup, so read
            // it best-effort and let the popup assertions run regardless.
            truth = parseYoutubePlayerGroundTruth(
                await readYoutubePlayerResponse(page, timeoutMs).catch(() => null),
            );
            if (!truth || truth.playabilityStatus !== "OK" || truth.videoBytesByHeight.size === 0) {
                return {};
            }
            const evidence = `YouTube's own watch page reported playabilityStatus OK with ${truth.videoBytesByHeight.size} video resolutions`;
            return { confirmPlayable: () => Promise.resolve(evidence) };
        },
        async assertPopup({ popupText, mediaCacheKeys }) {
            const rows = parsePopupFormatRows(popupText).filter(
                (r) => r.resolution > 0 && Boolean(r.isLive) === spec.isLive,
            );
            const minRows = spec.isLive ? 2 : 3;
            if (rows.length < minRows) {
                throw new Error(
                    `Expected >=${minRows} ${spec.isLive ? "live" : "VOD"} YouTube quality tiers, got ${rows.length}. Popup: ${popupText.slice(0, 260)}`,
                );
            }
            if (!truth) {
                throw new InconclusiveError(
                    `Popup listed ${rows.length} tiers, but YouTube's player response could not be read from the page for ground truth`,
                );
            }
            if (truth.isLive !== spec.isLive) {
                throw new InconclusiveError(
                    `Expected a ${spec.isLive ? "live" : "VOD"} video, but ${truth.videoId} is ${truth.isLive ? "live" : "VOD"}`,
                );
            }
            const videoId = truth.videoId;
            if (
                !mediaCacheKeys.some((key) => key.startsWith("youtube:") && key.includes(videoId))
            ) {
                throw new Error(
                    `YouTube estimate for ${videoId} was not cached: ${JSON.stringify(mediaCacheKeys)}`,
                );
            }

            const { verifiedCount, maxErrPct } = assertRowsMatchYoutubePlayer(rows, truth);
            if (truth.durationSeconds) assertRateMatchesDuration(rows, truth.durationSeconds);

            const top = rows[0]!;
            const topSize = spec.isLive
                ? `${formatSiBytes((top.rateBytesPerMin ?? 0) * 60)}/hour`
                : formatSiBytes(top.sizeBytes);
            return {
                detail: `"${extractPopupTitle(popupText)}" · ${top.label} ${topSize} (${verifiedCount} tiers matched YouTube's player response, max ${maxErrPct.toFixed(2)}% diff)`,
            };
        },
    });
}

export const PLATFORM_CHECKS: readonly LiveCheck[] = [
    defineYoutubeCheck({
        name: "youtube-vod",
        kind: "platform-vod",
        url: YOUTUBE_VOD_URL,
        isLive: false,
    }),
    defineYoutubeCheck({
        name: "youtube-live",
        kind: "platform-live",
        isLive: true,
        async url() {
            for (const channelLiveUrl of YOUTUBE_24_7_LIVE_CHANNELS) {
                const watchUrl = await resolveYoutubeChannelLiveUrl(channelLiveUrl).catch(
                    () => null,
                );
                if (watchUrl) return watchUrl;
            }
            throw new InconclusiveError(
                `Could not resolve a current broadcast (channels offline, or YouTube blocked this IP): ${YOUTUBE_24_7_LIVE_CHANNELS.join(", ")}`,
            );
        },
    }),
    defineLiveHlsPlatformCheck({
        name: "twitch-live",
        kind: "platform-live",
        platform: "Twitch",
        discover: discoverLiveTwitchGroundTruth,
        fetchTiers: fetchTwitchChannelBandwidths,
        pageUrl: (channel) => `https://www.twitch.tv/${channel}`,
    }),
    defineLiveHlsPlatformCheck({
        name: "embed-twitch",
        kind: "platform-embed",
        platform: "Twitch",
        discover: discoverLiveTwitchGroundTruth,
        fetchTiers: fetchTwitchChannelBandwidths,
        pageUrl: (channel) => `https://www.multitwitch.tv/${channel}`,
        waitForPlayer: (page, timeoutMs) =>
            waitForEmbedFrame(page, /player\.twitch\.tv\/\?/i, timeoutMs),
    }),
    defineLiveHlsPlatformCheck({
        name: "kick-live",
        kind: "platform-live",
        platform: "Kick",
        discover: discoverLiveKickGroundTruth,
        fetchTiers: fetchKickChannelBandwidths,
        pageUrl: (channel) => `https://kick.com/${channel}`,
    }),
];
