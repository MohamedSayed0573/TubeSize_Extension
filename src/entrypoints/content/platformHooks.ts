import type { DisplayFormat } from "@app-types/platforms.types";
import type { PlatformId } from "@app-types/types";
import type { EstimateMediaOptions } from "@lib/mediaEstimate";

import { createThumbnailHoverController } from "./hoverPreview/thumbnailHover";
import { createYoutubePlaylistSummaryController } from "./playlistSummary";
import { clearQualityMenu, injectQualityMenu } from "./qualityMenuInjector";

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
        isInitialLoad: boolean;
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

export const CONTENT_PLATFORM_HOOKS: Partial<Record<PlatformId, ContentPlatformHooks>> = {
    youtube: {
        mount: ({ isTopFrame, url, isInitialLoad }) => {
            if (!isTopFrame) return undefined;
            const thumbnailHover = createThumbnailHoverController();
            const playlistSummary = createYoutubePlaylistSummaryController();
            playlistSummary.onNavigate(url, isInitialLoad);
            return {
                onNavigate: (nextUrl) => {
                    thumbnailHover.dismiss();
                    playlistSummary.onNavigate(nextUrl, false);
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
        onFormatsLoaded: (formats, signal) => {
            void injectQualityMenu(formats, signal);
        },
        onDispose: clearQualityMenu,
    },
};
