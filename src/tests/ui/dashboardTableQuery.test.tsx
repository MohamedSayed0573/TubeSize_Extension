import { describe, expect, test } from "bun:test";

import VideosTable from "@pages/dashboard/platform/videosTable";
import AllSitesTable from "@pages/dashboard/scope/allSitesTable";
import { toOrigin } from "@shared/domain/domain";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import { toDateKey } from "@shared/utils/dateUtils";
import { formatBytes } from "@shared/utils/format";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";

import type { SiteUsage } from "@/db";

import { renderApp, screen, waitFor } from "../render";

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
    return {
        mediaId,
        title,
        date: toDateKey(date)!,
        usage: mb * 1_000_000,
        ...meta,
    };
}

const VIDEO_ROWS = [
    videoRow("v1", "Rust in 100 seconds", "2026-03-01", 900),
    videoRow("v2", "Lofi beats to study to", "2026-03-04", 400),
];

function LocationSearch() {
    return <output aria-label="Location search">{useLocation().search}</output>;
}

const firstBodyRow = () => screen.getAllByRole("row")[1];

const SEARCHABLE_SITES: SiteUsage[] = [
    {
        day: toDateKey("2026-03-15")!,
        usage: {
            [toOrigin("https://youtube.com")!]: 500,
            [toOrigin("https://drive.google.com")!]: 300,
            [toOrigin("https://example.org")!]: 900,
            [toOrigin("https://zeta.io")!]: 100,
            [toOrigin("https://mail.google.com")!]: 200,
        },
    },
];

const SEARCHABLE_VIDEOS: PlatformWatchRow[] = [
    { ...videoRow("a", "Crème Lofi Beats", "2026-03-02", 200), channelName: "Chill Hop" },
    { ...videoRow("b", "Rust in 100 seconds", "2026-03-01", 900), channelName: "Fireship" },
    { ...videoRow("c", "", "2026-03-05", 50), channelName: "Untitled Uploads" },
    { ...videoRow("d", "Beats to study to", "2026-03-05", 400), channelName: "Lofi Girl" },
];

function shownSites(search: string) {
    const { unmount } = renderApp(<AllSitesTable usage={SEARCHABLE_SITES} />, {
        route: `/?${search}`,
    });
    const sites = screen.queryAllByRole("link").map((link) => link.textContent);
    unmount();
    return sites;
}

function shownChannels(search: string) {
    const { unmount } = renderApp(<VideosTable rows={SEARCHABLE_VIDEOS} platform="youtube" />, {
        route: `/?${search}`,
    });
    const channels = screen
        .queryAllByText(/^(?:Chill Hop|Fireship|Untitled Uploads|Lofi Girl)$/)
        .map((channel) => channel.textContent);
    unmount();
    return channels;
}

describe("table search", () => {
    test("keeps every typed letter while the page address is still updating", async () => {
        const navigation = Promise.withResolvers<null>();
        const router = createMemoryRouter(
            [
                {
                    path: "/",
                    element: <AllSitesTable usage={SEARCHABLE_SITES} />,
                    loader: () => navigation.promise,
                },
            ],
            { hydrationData: { loaderData: { "0": null } } },
        );
        const { user } = renderApp(<RouterProvider router={router} />, {
            providers: "query",
        });
        const searchBox = screen.getByRole("searchbox", { name: "Search sites" });

        await user.type(searchBox, "google");
        expect(searchBox).toHaveValue("google");

        navigation.resolve(null);
        await waitFor(() => {
            expect(router.state.location.search).toBe("?q=google");
        });
        expect(searchBox).toHaveValue("google");
    });

    test("matches site domains and labels case-insensitively", () => {
        expect(shownSites("q=GOOGLE")).toEqual(["drive.google.com", "mail.google.com"]);
        expect(shownSites("q=gmail")).toEqual(["mail.google.com"]);
    });

    test("matches video titles and channel names together, requiring every term", () => {
        expect(shownChannels("q=fireship")).toEqual(["Fireship"]);
        expect(shownChannels("q=lofi")).toEqual(["Lofi Girl", "Chill Hop"]);
        expect(shownChannels("q=study girl")).toEqual(["Lofi Girl"]);
        expect(shownChannels("q=untitled")).toEqual(["Untitled Uploads"]);
    });

    test("ignores diacritics and surrounding whitespace, and a blank search shows everything", () => {
        expect(shownChannels("q=  creme ")).toEqual(["Chill Hop"]);
        expect(shownChannels("q=  ")).toHaveLength(4);
    });
});

describe("table sort", () => {
    const LARGEST_SITES = [
        "example.org",
        "youtube.com",
        "drive.google.com",
        "mail.google.com",
        "zeta.io",
    ];

    test("orders sites by data used or by name", () => {
        expect(shownSites("")).toEqual(LARGEST_SITES);
        expect(shownSites("sort=smallest")).toEqual(LARGEST_SITES.toReversed());
        expect(shownSites("sort=name")).toEqual(LARGEST_SITES.toSorted());
    });

    test("orders videos by size, by date with same-day ties largest first, or by title with untitled last", () => {
        const [chill, fire, untitled, girl] = [
            "Chill Hop",
            "Fireship",
            "Untitled Uploads",
            "Lofi Girl",
        ];
        expect(shownChannels("")).toEqual([fire, girl, chill, untitled]);
        expect(shownChannels("sort=smallest")).toEqual([untitled, chill, girl, fire]);
        expect(shownChannels("sort=newest")).toEqual([girl, untitled, chill, fire]);
        expect(shownChannels("sort=oldest")).toEqual([fire, chill, girl, untitled]);
        expect(shownChannels("sort=title")).toEqual([girl, chill, fire, untitled]);
    });

    test("falls back to largest first for a sort the table does not have", () => {
        expect(shownSites("sort=newest")).toEqual(LARGEST_SITES);
        expect(shownSites("sort=toString")).toEqual(LARGEST_SITES);
    });
});

describe("AllSitesTable search", () => {
    test("filters sites by domain, totals only matching rows, and keeps the query in the URL", async () => {
        const { user } = renderApp(
            <>
                <AllSitesTable usage={makeSiteUsage(30)} />
                <LocationSearch />
            </>,
        );

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), "site02");

        await waitFor(() => {
            expect(screen.queryByText("site001.com")).not.toBeInTheDocument();
        });
        const site020To029Bytes = (11 + 10 + 9 + 8 + 7 + 6 + 5 + 4 + 3 + 2) * 1_000_000;
        expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent(
            formatBytes(site020To029Bytes),
        );
        expect(screen.getByLabelText("Location search")).toHaveTextContent("?q=site02");
    });

    test("returns to page 1 when the query changes", async () => {
        const { user } = renderApp(<AllSitesTable usage={makeSiteUsage(60)} />);

        await user.click(screen.getByRole("button", { name: "Last page" }));
        expect(screen.getByText("Page 3 of 3")).toBeInTheDocument();

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), ".com");
        expect(await screen.findByText("Page 1 of 3")).toBeInTheDocument();
    });

    test("shows a no-match message instead of an empty table", async () => {
        const { user } = renderApp(<AllSitesTable usage={makeSiteUsage(3)} />);

        await user.type(screen.getByRole("searchbox", { name: "Search sites" }), "nothing");

        expect(await screen.findByText("No matches for “nothing”")).toBeInTheDocument();
        expect(screen.queryByRole("table")).not.toBeInTheDocument();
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
