import type { DisplayFormat } from "@app-types/platforms.types";
import type { PlatformId } from "@app-types/types";
import type { EstimateMediaOptions } from "@shared/domain/mediaEstimateClient";

import { createThumbnailHoverController } from "./hoverPreview";
import { createYoutubePlaylistSummaryController } from "./playlistSummary";
import {
    clearQualityMenu,
    injectQualityMenu,
    KICK_QUALITY_MENU,
    type QualityMenuAdapter,
    TWITCH_QUALITY_MENU,
    YOUTUBE_QUALITY_MENU,
} from "./qualityMenuInjector";

export type PlatformSessionController = {
    onNavigate?: (url: string) => void;
    dispose: () => void;
};

export type ContentPlatformHooks = {
    /**
     * Mount a tab-scoped platform controller that lives across SPA navigations,
     * including non-media pages (e.g. YouTube home/search feeds).
     */
    mount?: (context: {
        isTopFrame: boolean;
        url: string;
    }) => PlatformSessionController | undefined;
    getLoadOptions?: (context: { isInitialLoad: boolean }) => Pick<EstimateMediaOptions, "html">;
    onFormatsLoaded?: (formats: readonly DisplayFormat[], signal: AbortSignal) => void;
    onDispose?: () => void;
};

const YT_INITIAL_PLAYER_ASSIGNMENT_REGEX = /\bytInitialPlayerResponse\s*=\s*\{/;

/**
 * YouTube only writes `ytInitialPlayerResponse` on a full page load. After an
 * SPA navigation it still describes the previous video, so it can only be
 * trusted on the initial navigation (`isInitialLoad === true`).
 */
function scrapeYoutubeInitialHtml(isInitialLoad: boolean): string | undefined {
    if (!isInitialLoad) return undefined;
    return [...document.scripts].find((script) =>
        YT_INITIAL_PLAYER_ASSIGNMENT_REGEX.test(script.textContent),
    )?.textContent;
}

function qualityMenuHooks(
    adapter: QualityMenuAdapter,
): Pick<ContentPlatformHooks, "onFormatsLoaded" | "onDispose"> {
    return {
        onFormatsLoaded: (formats, signal) => {
            void injectQualityMenu(adapter, formats, signal);
        },
        onDispose: clearQualityMenu,
    };
}

export const CONTENT_PLATFORM_HOOKS: Partial<Record<PlatformId, ContentPlatformHooks>> = {
    youtube: {
        mount: ({ isTopFrame, url }) => {
            if (!isTopFrame) return undefined;
            const thumbnailHover = createThumbnailHoverController();
            const playlistSummary = createYoutubePlaylistSummaryController();
            playlistSummary.onNavigate(url);
            return {
                onNavigate: (nextUrl) => {
                    thumbnailHover.dismiss();
                    playlistSummary.onNavigate(nextUrl);
                },
                dispose: () => {
                    thumbnailHover.dispose();
                    playlistSummary.dispose();
                },
            };
        },
        getLoadOptions: ({ isInitialLoad }) => ({
            html: scrapeYoutubeInitialHtml(isInitialLoad),
        }),
        ...qualityMenuHooks(YOUTUBE_QUALITY_MENU),
    },
    twitch: qualityMenuHooks(TWITCH_QUALITY_MENU),
    kick: qualityMenuHooks(KICK_QUALITY_MENU),
};
