import { afterEach, describe, expect, test } from "bun:test";

import type { DateKey, VideoKey } from "@app-types/types";
import VideosTable from "@pages/dashboard/platform/videosTable";
import { toVideoKey } from "@shared/domain/platformUrl";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";

import { onBackgroundMessage } from "@/messaging";

import { renderApp, screen, waitFor } from "../render";

function makeRow(index: number, overrides: Partial<PlatformWatchRow> = {}): PlatformWatchRow {
    return {
        mediaId: `vid_${String(index).padStart(7, "0")}`,
        usage: 1000 - index,
        date: "2026-05-10" as DateKey,
        title: `Video ${index}`,
        channelName: "Channel",
        channelUrl: "https://www.youtube.com/@channel",
        thumbnailUrl: `https://i.ytimg.com/vi/${index}/hqdefault.jpg`,
        ...overrides,
    };
}

describe("watch history visible-rows metadata back-fill", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    function stubBackfill(): VideoKey[][] {
        const calls: VideoKey[][] = [];
        cleanups.push(
            onBackgroundMessage("backfillVideoMetadata", ({ data }) => {
                calls.push(data.videoKeys);
                return { success: true, data: null };
            }),
        );
        return calls;
    }

    test("requests back-fill only for missing or invalid rows on the current page", async () => {
        const calls = stubBackfill();
        const rows: PlatformWatchRow[] = [
            makeRow(0, { mediaId: "missing0001", title: undefined, thumbnailUrl: undefined }),
            makeRow(1, { mediaId: "broken00001", title: "Fallback", thumbnailUrl: "" }),
            ...Array.from({ length: 23 }, (_, i) => makeRow(i + 2)),
            makeRow(25, { mediaId: "page2miss01", title: undefined, thumbnailUrl: undefined }),
        ];

        const { user } = renderApp(<VideosTable rows={rows} platform="youtube" />);

        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0]).toEqual([
            toVideoKey("youtube", "missing0001"),
            toVideoKey("youtube", "broken00001"),
        ]);

        await user.click(screen.getByRole("button", { name: /next/i }));

        await waitFor(() => expect(calls).toHaveLength(2));
        expect(calls[1]).toEqual([toVideoKey("youtube", "page2miss01")]);
    });

    test("requests back-fill for rows a search hides because their metadata is missing", async () => {
        const calls = stubBackfill();
        const rows: PlatformWatchRow[] = [
            ...Array.from({ length: 25 }, (_, i) => makeRow(i)),
            makeRow(25, { mediaId: "page2miss01", title: undefined, thumbnailUrl: undefined }),
        ];

        const { user } = renderApp(<VideosTable rows={rows} platform="youtube" />);
        await user.type(
            screen.getByRole("searchbox", { name: "Search titles or channels" }),
            "python",
        );

        expect(await screen.findByText("No matches for “python”")).toBeInTheDocument();
        await waitFor(() => expect(calls).toHaveLength(1));
        expect(calls[0]).toEqual([toVideoKey("youtube", "page2miss01")]);
    });

    test("does not request back-fill when all visible rows have valid metadata", async () => {
        const calls = stubBackfill();
        const rows = [makeRow(0), makeRow(1)];

        renderApp(<VideosTable rows={rows} platform="youtube" />);

        expect(await screen.findByText("Video 0")).toBeInTheDocument();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(calls).toHaveLength(0);
    });
});
