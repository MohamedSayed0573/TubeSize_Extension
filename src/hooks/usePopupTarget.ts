import type { PageVideo } from "@app-types/types";
import { type ParsedPlatformMedia, parsePlatformUrl } from "@shared/domain/platformUrl";
import { getActiveTab } from "@shared/extension/browser";
import { useQuery } from "@tanstack/react-query";

import { sendBackgroundMessage } from "@/messaging";

export type NoVideoReason = "no-video" | "offscreen-video" | "protected-video";

export type PopupTarget =
    | { kind: "platform-video"; tabId?: number; tabUrl: string; parsed: ParsedPlatformMedia }
    | { kind: "youtube-playlist"; tabId?: number; tabUrl: string; playlistId: string }
    | { kind: "page-videos"; tabUrl?: string; videos: PageVideo[] }
    | { kind: "no-video"; tabUrl?: string; reason?: NoVideoReason };

export type PopupTargetState = { status: "pending" } | { status: "ready"; target: PopupTarget };

export function usePopupTarget(): PopupTargetState {
    const {
        data: tab,
        error,
        isPending: isTabPending,
        isError,
    } = useQuery({
        queryKey: ["tab"],
        queryFn: getActiveTab,
    });

    const tabId = tab?.tabId;
    const tabUrl = tab?.tabUrl;
    const parsed = tabUrl ? parsePlatformUrl(tabUrl) : undefined;
    const isDirectPlatformTarget = Boolean(
        tabUrl && (parsed?.kind === "media" || parsed?.kind === "playlist"),
    );
    const shouldScanTab = !isTabPending && !isDirectPlatformTarget && tabId !== undefined;

    const scanQuery = useQuery({
        queryKey: ["scanTabVideos", tabId, tabUrl],
        queryFn: async () => {
            const response = await sendBackgroundMessage("scanTabVideos", {
                tabId: tabId!,
            });
            return response.success ? response.data : undefined;
        },
        enabled: shouldScanTab,
        retry: false,
    });

    if (isError) throw error;
    if (isTabPending) return { status: "pending" };

    if (tabUrl && parsed?.kind === "media") {
        return {
            status: "ready",
            target: {
                kind: "platform-video",
                tabId,
                tabUrl,
                parsed,
            },
        };
    }

    if (tabUrl && parsed?.kind === "playlist") {
        return {
            status: "ready",
            target: {
                kind: "youtube-playlist",
                tabId,
                tabUrl,
                playlistId: parsed.playlistId,
            },
        };
    }

    if (tabId === undefined) {
        return {
            status: "ready",
            target: { kind: "no-video", tabUrl },
        };
    }

    if (scanQuery.isPending) {
        return { status: "pending" };
    }

    const videos = scanQuery.data?.videos ?? [];
    if (videos.length > 0) {
        return {
            status: "ready",
            target: {
                kind: "page-videos",
                tabUrl,
                videos,
            },
        };
    }

    const reason: NoVideoReason = scanQuery.data?.hasProtectedVideo
        ? "protected-video"
        : scanQuery.data?.hasOffscreenVideo
          ? "offscreen-video"
          : "no-video";

    return {
        status: "ready",
        target: {
            kind: "no-video",
            tabUrl,
            reason,
        },
    };
}
