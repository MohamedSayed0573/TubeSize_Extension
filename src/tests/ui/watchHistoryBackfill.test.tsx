import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { VideoKey } from "@app-types/types";
import { PlatformUsageContent } from "@pages/dashboard/platform/platformUsage";
import { toVideoKey } from "@shared/domain/platformUrl";
import { LIVE_METADATA_REFRESH_MS } from "@shared/domain/videoMetadataPolicy";

import { addVideoMetadata, addWatchHistory, clearDatabaseData } from "@/db";
import { onBackgroundMessage } from "@/messaging";

import { renderApp, screen, waitFor } from "../render";

describe("watch history metadata back-fill", () => {
    const cleanups: Array<() => void> = [];

    beforeEach(async () => {
        await clearDatabaseData();
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        await clearDatabaseData();
    });

    function stubBackfill(): VideoKey[][] {
        const calls: VideoKey[][] = [];
        cleanups.push(
            onBackgroundMessage("backfillVideoMetadata", ({ data }) => {
                calls.push(data.videoKeys);
                return {
                    success: true,
                    data: { attempted: data.videoKeys.length, updated: 0 },
                };
            }),
        );
        return calls;
    }

    test("requests back-fill for a watch-history row with no metadata", async () => {
        const key = toVideoKey("youtube", "missingmeta");
        await addWatchHistory({ [key]: 1234 });
        const calls = stubBackfill();

        renderApp(
            <PlatformUsageContent platform="youtube" scope={{ type: "range", range: "today" }} />,
        );

        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0]).toEqual([key]);
    });

    test("requests back-fill for a stale livestream row", async () => {
        const key = toVideoKey("kick", "stalelive");
        await addWatchHistory({ [key]: 999 });
        await addVideoMetadata({
            type: "kick",
            mediaId: "stalelive",
            contentType: "live",
            title: "Old live",
            channelName: "stalelive",
            channelUrl: "https://kick.com/stalelive",
            thumbnailUrl: "",
            fetchedAt: Date.now() - LIVE_METADATA_REFRESH_MS - 1,
        });
        const calls = stubBackfill();

        renderApp(
            <PlatformUsageContent platform="kick" scope={{ type: "range", range: "today" }} />,
        );

        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0]).toEqual([key]);
    });

    test("does not request back-fill when every row has fresh metadata", async () => {
        const key = toVideoKey("youtube", "freshmeta");
        await addWatchHistory({ [key]: 500 });
        await addVideoMetadata({
            type: "youtube",
            mediaId: "freshmeta",
            contentType: "vod",
            title: "Fresh title",
            channelName: "Channel",
            channelUrl: "",
            thumbnailUrl: "",
        });
        const calls = stubBackfill();

        renderApp(
            <PlatformUsageContent platform="youtube" scope={{ type: "range", range: "today" }} />,
        );

        expect(await screen.findByText("Fresh title")).toBeInTheDocument();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(calls).toHaveLength(0);
    });
});
