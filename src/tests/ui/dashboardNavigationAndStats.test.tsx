import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import { AppProviders } from "@layouts/appProviders";
import { UsageChartSection } from "@pages/dashboard/overview/chartSection";
import { StatsRow } from "@pages/dashboard/overview/statsRow";
import PlatformUsage from "@pages/dashboard/platform/platformUsage";
import ScopePage from "@pages/dashboard/scope/scopePage";
import SiteDetailPage from "@pages/dashboard/scope/siteDetailPage";
import { toOrigin } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";
import { toDateKey } from "@shared/utils/dateUtils";
import { formatDate } from "@shared/utils/format";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";

import {
    addVideoMetadata,
    addWatchHistory,
    clearDatabaseData,
    setAllSiteUsage,
    type SiteUsage,
} from "@/db";

import { renderApp, screen, waitFor } from "../render";

function dateKey(value: string) {
    const parsed = toDateKey(value);
    if (!parsed) throw new Error(`Invalid test date key: ${value}`);
    return parsed;
}

function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

function LocationProbe() {
    const location = useLocation();
    return <output data-testid="location">{`${location.pathname}${location.search}`}</output>;
}

const OVERVIEW_USAGE: SiteUsage[] = [
    { day: dateKey("2026-05-20"), usage: { [origin("https://github.com")]: 5_000_000 } },
];

function renderDashboardRoute(initialPath: string) {
    return renderApp(
        <AppProviders>
            <MemoryRouter initialEntries={[initialPath]}>
                <LocationProbe />
                <Routes>
                    <Route path="/:date" element={<ScopePage />} />
                    <Route path="/site/:siteName" element={<SiteDetailPage />} />
                    <Route path="/platform/:platformId" element={<PlatformUsage />} />
                    <Route path="/site/:siteName" element={<SiteDetailPage />} />
                    <Route
                        path="/overview"
                        element={<UsageChartSection usage={OVERVIEW_USAGE} chart="daily" />}
                    />
                </Routes>
            </MemoryRouter>
        </AppProviders>,
        { providers: "query" },
    );
}

beforeEach(async () => {
    await clearDatabaseData();
});

afterEach(() => {
    setSystemTime();
});

describe("StatsRow", () => {
    test("links each range card to its page", () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        renderApp(<StatsRow usage={OVERVIEW_USAGE} />);

        expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
            "/today",
            "/week",
            "/month",
            "/lifetime",
        ]);
    });
});

test("StatsRow splits each total, and counts days without recorded uploads as downloaded", () => {
    setSystemTime(new Date("2026-05-20T12:00:00"));
    const github = origin("https://github.com");
    renderApp(
        <MemoryRouter>
            <StatsRow
                usage={[
                    { day: dateKey("2026-05-19"), usage: { [github]: 5_000_000 } },
                    {
                        day: dateKey("2026-05-20"),
                        usage: { [github]: 3_000_000 },
                        uploads: { [github]: 1_000_000 },
                    },
                ]}
            />
        </MemoryRouter>,
        { providers: "query" },
    );

    expect(screen.getByRole("link", { name: /^Today/ })).toHaveTextContent(
        /^Today3 MBDownloaded2 MB Uploaded1 MB$/,
    );
    expect(screen.getByRole("link", { name: /^Lifetime/ })).toHaveTextContent(
        /^Lifetime8 MBDownloaded7 MB Uploaded1 MB$/,
    );
});

test("the site page splits the site's own total, and each of its days", async () => {
    await setAllSiteUsage([
        { day: dateKey("2026-05-19"), usage: { [origin("https://github.com")]: 5_000_000 } },
        {
            day: dateKey("2026-05-20"),
            usage: {
                [origin("https://github.com")]: 3_000_000,
                [origin("https://example.com")]: 9_000_000,
            },
            uploads: { [origin("https://github.com")]: 1_000_000 },
        },
    ]);
    renderDashboardRoute("/site/github.com");

    expect(await screen.findByRole("row", { name: /2026-05-20/ })).toHaveTextContent(
        /3 MBDownloaded2 MB Uploaded1 MB$/,
    );
    expect(screen.getByRole("row", { name: /2026-05-19/ })).toHaveTextContent(
        /5 MBDownloaded5 MB Uploaded0 B$/,
    );
    expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent(
        /^Total8 MBDownloaded7 MB Uploaded1 MB$/,
    );
    // Once in the page header and once in the table's total row.
    expect(screen.getAllByText("7 MB")).toHaveLength(2);
});

test("a date-range page splits its total and each site, merging days and subdomains", async () => {
    const youtube = origin("https://www.youtube.com");
    const mobileYoutube = origin("https://m.youtube.com");
    const github = origin("https://github.com");
    await setAllSiteUsage([
        { day: dateKey("2026-05-18"), usage: { [youtube]: 5_000_000 } },
        {
            day: dateKey("2026-05-19"),
            usage: { [youtube]: 3_000_000, [github]: 4_000_000 },
            uploads: { [youtube]: 1_000_000, [github]: 3_000_000 },
        },
        {
            day: dateKey("2026-05-20"),
            usage: { [mobileYoutube]: 2_000_000 },
            uploads: { [mobileYoutube]: 2_000_000 },
        },
        // Outside the range, so it must not count.
        {
            day: dateKey("2026-05-21"),
            usage: { [github]: 50_000_000 },
            uploads: { [github]: 50_000_000 },
        },
    ]);
    const { user } = renderDashboardRoute("/2026-05-18..2026-05-20");

    expect(await screen.findByRole("row", { name: /youtube\.com/ })).toHaveTextContent(
        /10 MBDownloaded7 MB Uploaded3 MB$/,
    );
    expect(screen.getByRole("row", { name: /github\.com/ })).toHaveTextContent(
        /4 MBDownloaded1 MB Uploaded3 MB$/,
    );
    expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent(
        /^Total14 MBDownloaded8 MB Uploaded6 MB$/,
    );
    // Once in the page header and once in the table's total row.
    expect(screen.getAllByText("8 MB")).toHaveLength(2);

    await user.type(screen.getByRole("searchbox", { name: "Search sites" }), "github");
    await waitFor(() => {
        expect(screen.getByRole("row", { name: /^Total/ })).toHaveTextContent(
            /^Total4 MBDownloaded1 MB Uploaded3 MB$/,
        );
    });
});

describe("ScopePage day-to-day navigation", () => {
    test("steps through populated and empty days and disables Next day on today", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const gh = origin("https://github.com");
        const yt = origin("https://www.youtube.com");
        await setAllSiteUsage([
            { day: dateKey("2026-05-18"), usage: { [gh]: 3_000_000 } },
            { day: dateKey("2026-05-20"), usage: { [yt]: 5_000_000 } },
        ]);
        const { user } = renderDashboardRoute("/today");

        expect(await screen.findByRole("button", { name: "Next day" })).toBeDisabled();
        await user.click(screen.getByRole("link", { name: "Previous day" }));
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-19");
            expect(screen.getByText("No usage data available.")).toBeTruthy();
        });

        await user.click(screen.getByRole("link", { name: "Previous day" }));
        expect(await screen.findByRole("link", { name: "github.com" })).toHaveAttribute(
            "href",
            "/site/github.com",
        );

        await user.click(screen.getByRole("link", { name: "Next day" }));
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-19");
        });
    });

    test("shows the site's own icon on its page", async () => {
        await setAllSiteUsage([
            {
                day: dateKey("2026-05-20"),
                usage: {
                    [origin("https://github.com")]: 5_000,
                    [origin("https://app.example.com")]: 1_000,
                },
            },
        ]);
        renderDashboardRoute("/site/example.com");

        const icon = await screen.findByRole("img", { name: "Website" });
        expect(new URL(icon.getAttribute("src") ?? "").searchParams.get("pageUrl")).toBe(
            "https://app.example.com",
        );
    });

    test("keeps the table search and sort while stepping days and changing range from the header", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const { user } = renderDashboardRoute("/2026-05-20?q=git&sort=name");

        await user.click(await screen.findByRole("link", { name: "Previous day" }));
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-19?q=git&sort=name");
        });

        await user.click(screen.getByRole("button", { name: "Change range" }));
        await user.click(screen.getByRole("button", { name: "This month" }));
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe(
                "/2026-05-01..2026-05-20?q=git&sort=name",
            );
        });
    });

    test.each([
        ["/today", "2026-05-20", "2026-05-20"],
        ["/2026-05-03", "2026-05-03", "2026-05-03"],
        ["/week", "2026-05-14", "2026-05-20"],
        ["/lifetime", "2026-05-14", "2026-05-20"],
        ["/2026-05-01..2026-05-05", "2026-05-01", "2026-05-05"],
        ["/platform/youtube?range=month", "2026-04-21", "2026-05-20"],
    ])(
        "%s prefills the header Change range picker with the current scope",
        async (path, from, to) => {
            setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
            const { user } = renderDashboardRoute(path);

            await user.click(await screen.findByRole("button", { name: "Change range" }));

            expect(screen.getByLabelText("From")).toHaveValue(from);
            expect(screen.getByLabelText("To")).toHaveValue(to);
        },
    );

    test("titles a custom range scope with its date span", async () => {
        renderDashboardRoute("/2026-05-01..2026-05-05");

        const title = formatDate([dateKey("2026-05-01"), dateKey("2026-05-05")]);
        expect(await screen.findByRole("heading", { level: 1, name: title })).toBeTruthy();
    });
});

describe("CustomDateRangePicker", () => {
    test("rejects inverted and future ranges and applies a single day as a date", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const { user } = renderDashboardRoute("/overview");

        await user.click(screen.getByRole("button", { name: "Custom Range" }));
        const fromInput = screen.getByLabelText("From");
        const toInput = screen.getByLabelText("To");
        const applyBtn = screen.getByRole("button", { name: "Apply" });

        await user.clear(fromInput);
        await user.type(fromInput, "2026-05-25");
        expect(screen.getByRole("alert")).toHaveTextContent(
            "Start date must be on or before end date",
        );
        expect(applyBtn).toBeDisabled();

        await user.clear(toInput);
        await user.type(toInput, "2026-05-26");
        expect(screen.getByRole("alert")).toHaveTextContent("Dates cannot be in the future");
        expect(applyBtn).toBeDisabled();

        await user.clear(fromInput);
        await user.type(fromInput, "2026-05-12");
        await user.clear(toInput);
        await user.type(toInput, "2026-05-12");
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.getByText("1 Day")).toBeTruthy();

        await user.click(applyBtn);
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-12");
        });
    });
});

describe("PlatformUsage with custom date range query params", () => {
    test("filters watch history and displays formatted range title", async () => {
        setSystemTime(new Date(2026, 4, 5, 10, 0, 0));
        await addWatchHistory({ [toVideoKey("youtube", "inRangeVid1")]: 4_000_000 });
        setSystemTime(new Date(2026, 4, 15, 10, 0, 0));
        await addWatchHistory({ [toVideoKey("youtube", "outRangeVid")]: 9_000_000 });
        const video = {
            type: "youtube",
            channelName: "",
            channelUrl: "",
            thumbnailUrl: "",
        } as const;
        await addVideoMetadata({ ...video, mediaId: "inRangeVid1", title: "Inside Range Video" });
        await addVideoMetadata({ ...video, mediaId: "outRangeVid", title: "Outside Range Video" });

        renderDashboardRoute("/platform/youtube?from=2026-05-01&to=2026-05-10");

        expect(await screen.findByText("Inside Range Video")).toBeTruthy();
        expect(screen.queryByText("Outside Range Video")).toBeNull();
        const range = formatDate([dateKey("2026-05-01"), dateKey("2026-05-10")]);
        expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
            `Total Usage (${range}) on YouTube`,
        );
    });

    test("changes range from the header and keeps the platform, search and sort", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const { user } = renderDashboardRoute("/platform/youtube?range=week&q=py&sort=newest");

        await user.click(await screen.findByRole("button", { name: "Change range" }));
        await user.click(screen.getByRole("button", { name: "Last month" }));

        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe(
                "/platform/youtube?q=py&sort=newest&from=2026-04-01&to=2026-04-30",
            );
        });
    });
});
