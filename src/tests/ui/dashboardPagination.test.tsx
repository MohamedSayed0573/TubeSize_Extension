import { describe, expect, test } from "bun:test";

import { usePagination } from "@hooks/usePagination";
import VideosTable from "@pages/dashboard/platform/videosTable";
import AllSitesTable from "@pages/dashboard/scope/allSitesTable";
import DailyUsageTable from "@pages/dashboard/scope/dailyUsageTable";
import { toOrigin } from "@shared/domain/domain";
import type { PlatformWatchRow, SiteDailyUsageEntry } from "@shared/domain/usageAggregation";
import { toDateKey } from "@shared/utils/dateUtils";
import { formatBytes } from "@shared/utils/format";

import type { SiteUsage } from "@/db";

import { act, renderApp, renderAppHook, screen } from "../render";

function makeVideoRows(count: number, platform: "youtube" | "twitch" | "kick" = "youtube") {
    const rows: PlatformWatchRow[] = [];
    for (let i = 0; i < count; i++) {
        const day = String((i % 28) + 1).padStart(2, "0");
        rows.push({
            date: toDateKey(`2026-03-${day}`)!,
            mediaId: `${platform}_video_${i + 1}`,
            usage: (count - i) * 1_000_000,
            title: `Video #${i + 1}`,
            channelName: `Channel ${i + 1}`,
            channelUrl: undefined,
            thumbnailUrl: `https://example.com/thumb-${i + 1}.jpg`,
        });
    }
    return rows;
}

function makeSiteUsage(siteCount: number): SiteUsage[] {
    const usage: Record<ReturnType<typeof toOrigin> & string, number> = {};
    for (let i = 0; i < siteCount; i++) {
        const origin = toOrigin(`https://site${String(i + 1).padStart(3, "0")}.com`)!;
        usage[origin] = (siteCount - i) * 1_000_000;
    }
    return [{ day: toDateKey("2026-03-15")!, usage }];
}

function makeDailyEntries(dayCount: number): SiteDailyUsageEntry[] {
    const entries: SiteDailyUsageEntry[] = [];
    const base = new Date(Date.UTC(2026, 2, 1));
    for (let i = 0; i < dayCount; i++) {
        const d = new Date(base.getTime() + i * 86_400_000);
        const yyyy = d.getUTCFullYear();
        const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
        const dd = String(d.getUTCDate()).padStart(2, "0");
        entries.push({
            day: toDateKey(`${yyyy}-${mm}-${dd}`)!,
            bytes: (dayCount - i) * 1_000_000,
        });
    }
    return entries;
}

describe("usePagination", () => {
    test("disables pagination when item count is within the minimum page size", () => {
        const items = Array.from({ length: 25 }, (_, i) => i + 1);
        const { result } = renderAppHook(() => usePagination(items));

        expect(result.current.shouldPaginate).toBe(false);
        expect(result.current.totalPages).toBe(1);
        expect(result.current.page).toBe(1);
        expect(result.current.pageItems).toHaveLength(25);
    });

    test("paginates slices, resets to page 1 on page size change, and clamps when items shrink", () => {
        const initialItems = Array.from({ length: 60 }, (_, i) => i + 1);
        const { result, rerender } = renderAppHook(({ items }) => usePagination(items), {
            initialProps: { items: initialItems },
        });

        expect(result.current.shouldPaginate).toBe(true);
        expect(result.current.totalPages).toBe(3);
        expect(result.current.pageItems).toEqual(initialItems.slice(0, 25));

        act(() => {
            result.current.setPage(3);
        });
        expect(result.current.page).toBe(3);
        expect(result.current.startIndex).toBe(50);
        expect(result.current.endIndex).toBe(60);
        expect(result.current.pageItems).toEqual(initialItems.slice(50, 60));

        // Shrinking the list automatically clamps the page without needing an effect.
        rerender({ items: initialItems.slice(0, 30) });
        expect(result.current.totalPages).toBe(2);
        expect(result.current.page).toBe(2);
        expect(result.current.pageItems).toEqual(initialItems.slice(25, 30));

        // Changing page size resets back to page 1.
        act(() => {
            result.current.setPageSize(50);
        });
        expect(result.current.page).toBe(1);
        expect(result.current.pageSize).toBe(50);
        expect(result.current.pageItems).toHaveLength(30);
    });
});

describe("VideosTable pagination", () => {
    test("hides pagination controls when there are 25 or fewer videos", () => {
        renderApp(<VideosTable rows={makeVideoRows(10)} platform="youtube" />);

        expect(
            screen.queryByRole("navigation", { name: "Table pagination" }),
        ).not.toBeInTheDocument();
        expect(screen.getAllByRole("row")).toHaveLength(11); // 1 header + 10 body rows
    });

    test("paginates long watch history with global rank numbers and lazy thumbnails", async () => {
        const rows = makeVideoRows(60, "twitch");
        const { user } = renderApp(<VideosTable rows={rows} platform="twitch" />);

        expect(screen.getByRole("navigation", { name: "Table pagination" })).toBeInTheDocument();
        expect(screen.getByText("Showing 1–25 of 60")).toBeInTheDocument();
        expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
        expect(screen.getByText("Video #1")).toBeInTheDocument();
        expect(screen.getByText("Video #25")).toBeInTheDocument();
        expect(screen.queryByText("Video #26")).not.toBeInTheDocument();

        // Only 25 body rows + 1 header row are mounted in the DOM.
        expect(screen.getAllByRole("row")).toHaveLength(26);
        const thumbnails = screen.getAllByRole("img");
        expect(thumbnails).toHaveLength(25);
        expect(thumbnails[0]).toHaveAttribute("loading", "lazy");

        const firstBtn = screen.getByRole("button", { name: "First page" });
        const prevBtn = screen.getByRole("button", { name: "Previous page" });
        const nextBtn = screen.getByRole("button", { name: "Next page" });
        const lastBtn = screen.getByRole("button", { name: "Last page" });

        expect(firstBtn).toBeDisabled();
        expect(prevBtn).toBeDisabled();
        expect(nextBtn).toBeEnabled();
        expect(lastBtn).toBeEnabled();

        await user.click(nextBtn);
        expect(screen.getByText("Showing 26–50 of 60")).toBeInTheDocument();
        expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
        expect(screen.getByText("Video #26")).toBeInTheDocument();
        expect(screen.getByText("26")).toBeInTheDocument();
        expect(screen.queryByText("Video #1")).not.toBeInTheDocument();

        await user.click(lastBtn);
        expect(screen.getByText("Showing 51–60 of 60")).toBeInTheDocument();
        expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();
        expect(screen.getAllByRole("row")).toHaveLength(11); // 1 header + 10 body rows
        expect(screen.getByText("Video #51")).toBeInTheDocument();
        expect(screen.getByText("Video #60")).toBeInTheDocument();
        expect(nextBtn).toBeDisabled();
        expect(lastBtn).toBeDisabled();

        await user.click(firstBtn);
        expect(screen.getByText("Showing 1–25 of 60")).toBeInTheDocument();
        expect(screen.getByText("Video #1")).toBeInTheDocument();
    });
});

describe("AllSitesTable pagination", () => {
    test("paginates long site lists while preserving full total in the footer", async () => {
        const usage = makeSiteUsage(35);
        const expectedTotalBytes = ((35 * 36) / 2) * 1_000_000;
        const { user } = renderApp(<AllSitesTable usage={usage} />);

        expect(screen.getByText("Showing 1–25 of 35")).toBeInTheDocument();
        expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
        expect(screen.getByText(formatBytes(expectedTotalBytes))).toBeInTheDocument();
        expect(screen.getByText("site001.com")).toBeInTheDocument();
        expect(screen.queryByText("site026.com")).not.toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Next page" }));
        expect(screen.getByText("Showing 26–35 of 35")).toBeInTheDocument();
        expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
        expect(screen.getByText("site026.com")).toBeInTheDocument();
        expect(screen.getByText("26")).toBeInTheDocument();
        expect(screen.getByText(formatBytes(expectedTotalBytes))).toBeInTheDocument();
    });
});

describe("DailyUsageTable pagination", () => {
    test("paginates long daily site usage tables while preserving total", async () => {
        const entries = makeDailyEntries(40);
        const totalUsage = entries.reduce((sum, entry) => sum + entry.bytes, 0);
        const { user } = renderApp(<DailyUsageTable usage={entries} totalUsage={totalUsage} />);

        expect(screen.getByText("Showing 1–25 of 40")).toBeInTheDocument();
        expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
        expect(screen.getByText(entries[0]!.day)).toBeInTheDocument();
        expect(screen.queryByText(entries[25]!.day)).not.toBeInTheDocument();
        expect(screen.getByText(formatBytes(totalUsage))).toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Next page" }));
        expect(screen.getByText("Showing 26–40 of 40")).toBeInTheDocument();
        expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
        expect(screen.getByText(entries[25]!.day)).toBeInTheDocument();
        expect(screen.getByText("26")).toBeInTheDocument();
    });
});
