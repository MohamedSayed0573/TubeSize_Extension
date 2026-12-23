import { describe, expect, test } from "bun:test";

import VideosTable from "@pages/dashboard/platform/videosTable";
import AllSitesTable from "@pages/dashboard/scope/allSitesTable";
import { toOrigin } from "@shared/domain/domain";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import { toDateKey } from "@shared/utils/dateUtils";
import { formatBytes } from "@shared/utils/format";
import { useLocation } from "react-router";

import type { SiteUsage } from "@/db";

import { renderApp, screen } from "../render";

function makeSiteUsage(siteCount: number): SiteUsage[] {
    const usage: Record<ReturnType<typeof toOrigin> & string, number> = {};
    for (let i = 0; i < siteCount; i++) {
        const origin = toOrigin(`https://site${String(i + 1).padStart(3, "0")}.com`)!;
        usage[origin] = (siteCount - i) * 1_000_000;
    }
    return [{ day: toDateKey("2026-03-15")!, usage }];
}

function makeVideoRows(): PlatformWatchRow[] {
    return [
        ["v1", "Rust in 100 seconds", "Fireship", "2026-03-01", 900],
        ["v2", "Lofi beats to study to", "Lofi Girl", "2026-03-04", 400],
        ["v3", "Tokyo night walk", "Rambalac", "2026-03-03", 200],
    ].map(([mediaId, title, channelName, date, mb]) => ({
        mediaId: String(mediaId),
        title: String(title),
        channelName: String(channelName),
        channelUrl: undefined,
        thumbnailUrl: `https://example.com/${mediaId}.jpg`,
        date: toDateKey(String(date))!,
        usage: Number(mb) * 1_000_000,
    }));
}

function LocationSearch() {
    return <output aria-label="Location search">{useLocation().search}</output>;
}

function bodyRowTexts(): string[] {
    const [, ...bodyRows] = screen.getAllByRole("row");
    return bodyRows.map((row) => row.textContent ?? "");
}

describe("AllSitesTable search", () => {
    test("filters sites by domain, totals only matching rows, and keeps the query in the URL", async () => {
        const { user } = renderApp(
            <>
                <AllSitesTable usage={makeSiteUsage(30)} />
                <LocationSearch />
            </>,
        );

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), "site02");

        const headerRow = 1;
        const matchingSiteRows = 10;
        const totalRow = 1;
        expect(screen.getAllByRole("row")).toHaveLength(headerRow + matchingSiteRows + totalRow);
        expect(screen.getByText("site020.com")).toBeInTheDocument();
        expect(screen.queryByText("site001.com")).not.toBeInTheDocument();
        const matchingBytes = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].reduce((sum, mb) => sum + mb, 0);
        expect(screen.getByText(formatBytes(matchingBytes * 1_000_000))).toBeInTheDocument();
        expect(screen.getByLabelText("Location search")).toHaveTextContent("?q=site02");
    });

    test("returns to page 1 when the query changes", async () => {
        const { user } = renderApp(<AllSitesTable usage={makeSiteUsage(60)} />);

        await user.click(screen.getByRole("button", { name: "Last page" }));
        expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), ".com");
        expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
        expect(screen.getByText("site001.com")).toBeInTheDocument();
    });

    test("shows a no-match message instead of an empty table", async () => {
        const { user } = renderApp(<AllSitesTable usage={makeSiteUsage(3)} />);

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), "nothing");

        expect(screen.queryByRole("table")).not.toBeInTheDocument();
        expect(screen.getByText("No matches for “nothing”")).toBeInTheDocument();
    });
});

describe("VideosTable search and sort", () => {
    test("filters videos by channel name", async () => {
        const { user } = renderApp(<VideosTable rows={makeVideoRows()} platform="youtube" />);

        await user.type(
            screen.getByRole("searchbox", { name: "Search titles or channels" }),
            "lofi girl",
        );

        expect(bodyRowTexts()).toHaveLength(1);
        expect(bodyRowTexts()[0]).toContain("Lofi beats to study to");
    });

    test("re-sorts by newest date from the sort menu and restores the choice after remount", async () => {
        const { user, rerender } = renderApp(
            <>
                <VideosTable key="first" rows={makeVideoRows()} platform="youtube" />
                <LocationSearch />
            </>,
        );
        expect(bodyRowTexts()[0]).toContain("Rust in 100 seconds");

        await user.click(screen.getByRole("combobox", { name: "Sort by" }));
        await user.click(await screen.findByRole("option", { name: "Newest first" }));

        expect(bodyRowTexts().map((text) => text.match(/2026-03-\d\d/)?.[0])).toEqual([
            "2026-03-04",
            "2026-03-03",
            "2026-03-01",
        ]);
        expect(screen.getByLabelText("Location search")).toHaveTextContent("?sort=newest");

        rerender(
            <>
                <VideosTable key="second" rows={makeVideoRows()} platform="youtube" />
                <LocationSearch />
            </>,
        );
        expect(bodyRowTexts()[0]).toContain("Lofi beats to study to");
        expect(screen.getByRole("combobox", { name: "Sort by" })).toHaveTextContent("Newest first");
    });

    test("shows the empty-usage state with the toolbar still available", () => {
        renderApp(<VideosTable rows={[]} platform="youtube" />);

        expect(
            screen.getByRole("searchbox", { name: "Search titles or channels" }),
        ).toBeInTheDocument();
        expect(screen.getByText("No usage data available.")).toBeInTheDocument();
        expect(screen.queryByRole("table")).not.toBeInTheDocument();
    });
});
