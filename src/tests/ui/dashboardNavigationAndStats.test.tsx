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

function shownDays() {
    return screen.getAllByRole("link", { name: /^May \d+, 2026$/ }).map((day) => day.textContent);
}

function renderDashboardRoute(initialPath: string) {
    return renderApp(
        <AppProviders>
            <MemoryRouter initialEntries={[initialPath]}>
                <LocationProbe />
                <Routes>
                    <Route path="/:date" element={<ScopePage />} />
                    <Route path="/site/:siteName" element={<SiteDetailPage />} />
                    <Route path="/platform/:platformId" element={<PlatformUsage />} />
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

    test("summarizes a site's days and sorts them from the table headers", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const github = origin("https://github.com");
        await setAllSiteUsage([
            { day: dateKey("2026-05-17"), usage: { [github]: 3_000_000 } },
            { day: dateKey("2026-05-19"), usage: { [github]: 1_000_000 } },
            { day: dateKey("2026-05-20"), usage: { [github]: 4_000_000 } },
        ]);
        const { user } = renderDashboardRoute("/site/github.com");

        expect(await screen.findByText("3 of 4")).toBeInTheDocument();
        expect(screen.getByText("2 MB")).toBeInTheDocument();
        expect(shownDays()).toEqual(["May 20, 2026", "May 19, 2026", "May 17, 2026"]);

        await user.click(screen.getByRole("button", { name: "Data used" }));
        expect(shownDays()).toEqual(["May 20, 2026", "May 17, 2026", "May 19, 2026"]);
        expect(screen.getByRole("columnheader", { name: "Data used" })).toHaveAttribute(
            "aria-sort",
            "descending",
        );

        await user.click(screen.getByRole("button", { name: "Data used" }));
        expect(shownDays()).toEqual(["May 19, 2026", "May 17, 2026", "May 20, 2026"]);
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
