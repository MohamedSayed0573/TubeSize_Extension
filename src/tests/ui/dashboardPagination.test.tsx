import { describe, expect, test } from "bun:test";

import VideosTable from "@pages/dashboard/platform/videosTable";
import AllSitesTable from "@pages/dashboard/scope/allSitesTable";
import DailyUsageTable from "@pages/dashboard/scope/dailyUsageTable";
import { toOrigin } from "@shared/domain/domain";
import { getTotalBytes, sumTraffic } from "@shared/domain/traffic";
import type {
    PlatformWatchRow,
    SiteDailyUsageEntry,
    SiteDailyUsageReport,
} from "@shared/domain/usageAggregation";
import { toDateKey } from "@shared/utils/dateUtils";
import { formatBytes } from "@shared/utils/format";

import type { SiteUsage } from "@/db";

import { renderApp, screen } from "../render";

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
            traffic: { downloaded: (dayCount - i) * 1_000_000, uploaded: 0 },
        });
    }
    return entries;
}

function toReport(days: SiteDailyUsageEntry[]): SiteDailyUsageReport {
    return {
        origin: undefined,
        days,
        traffic: sumTraffic(days.map(({ traffic }) => traffic)),
    };
}

describe("VideosTable pagination", () => {
    test("hides pagination controls when there are 25 or fewer videos", () => {
        renderApp(<VideosTable rows={makeVideoRows(10)} platform="youtube" />);

        expect(
            screen.queryByRole("navigation", { name: "Table pagination" }),
        ).not.toBeInTheDocument();
        expect(screen.getAllByRole("row")).toHaveLength(11);
    });

    test("paginates long watch history with global rank numbers and lazy thumbnails", async () => {
        const rows = makeVideoRows(51, "twitch");
        const { user } = renderApp(<VideosTable rows={rows} platform="twitch" />);

        expect(screen.getByRole("navigation", { name: "Table pagination" })).toBeInTheDocument();
        expect(screen.getByText("Showing 1–25 of 51")).toBeInTheDocument();
        expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
        expect(screen.getByText("Video #1")).toBeInTheDocument();
        expect(screen.getByText("Video #25")).toBeInTheDocument();
        expect(screen.queryByText("Video #26")).not.toBeInTheDocument();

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
        expect(screen.getByText("Showing 26–50 of 51")).toBeInTheDocument();
        expect(screen.getByText("Page 2 of 3")).toBeInTheDocument();
        expect(screen.getByText("Video #26")).toBeInTheDocument();
        expect(screen.getByText("26")).toBeInTheDocument();
        expect(screen.queryByText("Video #1")).not.toBeInTheDocument();

        await user.click(lastBtn);
        expect(screen.getByText("Showing 51–51 of 51")).toBeInTheDocument();
        expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();
        expect(screen.getAllByRole("row")).toHaveLength(2);
        expect(screen.getByText("Video #51")).toBeInTheDocument();
        expect(nextBtn).toBeDisabled();
        expect(lastBtn).toBeDisabled();

        await user.click(firstBtn);
        expect(screen.getByText("Showing 1–25 of 51")).toBeInTheDocument();
        expect(screen.getByText("Video #1")).toBeInTheDocument();
    });
});

describe("AllSitesTable pagination", () => {
    test("paginates long site lists while preserving full total in the footer", async () => {
        const usage = makeSiteUsage(26);
        const expectedTotalBytes = ((26 * 27) / 2) * 1_000_000;
        const { user } = renderApp(<AllSitesTable usage={usage} />);

        expect(screen.getByText("Showing 1–25 of 26")).toBeInTheDocument();
        expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
        expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent(
            formatBytes(expectedTotalBytes),
        );
        expect(screen.getByText("site001.com")).toBeInTheDocument();
        expect(screen.queryByText("site026.com")).not.toBeInTheDocument();

        await user.click(screen.getByRole("button", { name: "Next page" }));
        expect(screen.getByText("Showing 26–26 of 26")).toBeInTheDocument();
        expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
        expect(screen.getByText("site026.com")).toBeInTheDocument();
        expect(screen.getByText("26")).toBeInTheDocument();
        expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent(
            formatBytes(expectedTotalBytes),
        );
    });
});

describe("DailyUsageTable pagination", () => {
    test("paginates long daily site usage tables while preserving total", async () => {
        const entries = makeDailyEntries(26);
        const report = toReport(entries);
        const { user } = renderApp(<DailyUsageTable report={report} />);

        expect(screen.getByText("Showing 1–25 of 26")).toBeInTheDocument();
        expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
        expect(screen.getByText(entries[0]!.day)).toBeInTheDocument();
        expect(screen.queryByText(entries[25]!.day)).not.toBeInTheDocument();
        expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent(
            formatBytes(getTotalBytes(report.traffic)),
        );

        await user.click(screen.getByRole("button", { name: "Next page" }));
        expect(screen.getByText("Showing 26–26 of 26")).toBeInTheDocument();
        expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
        expect(screen.getByText(entries[25]!.day)).toBeInTheDocument();
        expect(screen.getByText("26")).toBeInTheDocument();
    });

    test("hides pagination controls up to 25 days", () => {
        renderApp(<DailyUsageTable report={toReport(makeDailyEntries(25))} />);

        expect(screen.getAllByRole("row")).toHaveLength(27); // header + 25 days + total
        expect(
            screen.queryByRole("navigation", { name: "Table pagination" }),
        ).not.toBeInTheDocument();
    });

    test("stays on the current page when usage updates, and moves back only when that page is gone", async () => {
        const entries = makeDailyEntries(60);
        const { user, rerender } = renderApp(<DailyUsageTable report={toReport(entries)} />);
        await user.click(screen.getByRole("button", { name: "Last page" }));
        expect(screen.getByText("Showing 51–60 of 60")).toBeInTheDocument();

        const updated = entries.map(({ day, traffic }) => ({
            day,
            traffic: { ...traffic, downloaded: traffic.downloaded + 1 },
        }));
        rerender(<DailyUsageTable report={toReport(updated)} />);
        expect(screen.getByText("Showing 51–60 of 60")).toBeInTheDocument();

        rerender(<DailyUsageTable report={toReport(updated.slice(0, 30))} />);
        expect(screen.getByText("Showing 26–30 of 30")).toBeInTheDocument();
        expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();
    });

    test("returns to page 1 when the page size changes", async () => {
        const { user } = renderApp(<DailyUsageTable report={toReport(makeDailyEntries(60))} />);
        await user.click(screen.getByRole("button", { name: "Last page" }));

        await user.click(screen.getByRole("combobox", { name: "Rows per page" }));
        await user.click(await screen.findByRole("option", { name: "50" }));

        expect(screen.getByText("Showing 1–50 of 60")).toBeInTheDocument();
    });
});
