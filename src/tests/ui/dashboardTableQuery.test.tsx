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

function videoRow(mediaId: string, title: string, date: string, mb: number): PlatformWatchRow {
    const meta = {
        channelName: "Channel",
        channelUrl: undefined,
        thumbnailUrl: "https://x.test/t.jpg",
    };
    return { mediaId, title, date: toDateKey(date)!, usage: mb * 1_000_000, ...meta };
}

const VIDEO_ROWS = [
    videoRow("v1", "Rust in 100 seconds", "2026-03-01", 900),
    videoRow("v2", "Lofi beats to study to", "2026-03-04", 400),
];

function LocationSearch() {
    return <output aria-label="Location search">{useLocation().search}</output>;
}

const firstBodyRow = () => screen.getAllByRole("row")[1];

describe("AllSitesTable search", () => {
    test("filters sites by domain, totals only matching rows, and keeps the query in the URL", async () => {
        const { user } = renderApp(
            <>
                <AllSitesTable usage={makeSiteUsage(30)} />
                <LocationSearch />
            </>,
        );

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), "site02");

        expect(screen.queryByText("site001.com")).not.toBeInTheDocument();
        const site020To029Bytes = (11 + 10 + 9 + 8 + 7 + 6 + 5 + 4 + 3 + 2) * 1_000_000;
        expect(screen.getByText(formatBytes(site020To029Bytes))).toBeInTheDocument();
        expect(screen.getByLabelText("Location search")).toHaveTextContent("?q=site02");
    });

    test("returns to page 1 when the query changes", async () => {
        const { user } = renderApp(<AllSitesTable usage={makeSiteUsage(60)} />);

        await user.click(screen.getByRole("button", { name: "Last page" }));
        expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), ".com");
        expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    });

    test("shows a no-match message instead of an empty table", async () => {
        const { user } = renderApp(<AllSitesTable usage={makeSiteUsage(3)} />);

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), "nothing");

        expect(screen.queryByRole("table")).not.toBeInTheDocument();
        expect(screen.getByText("No matches for “nothing”")).toBeInTheDocument();
    });
});

describe("VideosTable sort", () => {
    test("re-sorts by newest date from the sort menu and restores the choice after remount", async () => {
        const { user, rerender } = renderApp(
            <>
                <VideosTable key="first" rows={VIDEO_ROWS} platform="youtube" />
                <LocationSearch />
            </>,
        );
        expect(firstBodyRow()).toHaveTextContent("Rust in 100 seconds");

        await user.click(screen.getByRole("combobox", { name: "Sort by" }));
        await user.click(await screen.findByRole("option", { name: "Newest first" }));

        expect(firstBodyRow()).toHaveTextContent("Lofi beats to study to");
        expect(screen.getByLabelText("Location search")).toHaveTextContent("?sort=newest");

        rerender(
            <>
                <VideosTable key="second" rows={VIDEO_ROWS} platform="youtube" />
                <LocationSearch />
            </>,
        );
        expect(firstBodyRow()).toHaveTextContent("Lofi beats to study to");
        expect(screen.getByRole("combobox", { name: "Sort by" })).toHaveTextContent("Newest first");
    });
});
