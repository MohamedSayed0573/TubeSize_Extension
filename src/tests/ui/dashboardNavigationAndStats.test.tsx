import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";

import { AppProviders } from "@layouts/appProviders";
import { UsageChartSection } from "@pages/dashboard/overview/chartSection";
import { StatsRow } from "@pages/dashboard/overview/statsRow";
import PlatformUsage from "@pages/dashboard/platform/platformUsage";
import ScopePage from "@pages/dashboard/scope/scopePage";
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

describe("StatsRow context badges and daily averages", () => {
    test("renders trend badges and daily averages when history is sufficient", () => {
        setSystemTime(new Date(2026, 4, 31, 12, 0, 0));
        const yt = origin("https://www.youtube.com");

        const usage: SiteUsage[] = [
            { day: dateKey("2026-04-02"), usage: { [yt]: 10_000_000 } },
            { day: dateKey("2026-05-18"), usage: { [yt]: 4_000_000 } },
            { day: dateKey("2026-05-30"), usage: { [yt]: 1_000_000 } },
            { day: dateKey("2026-05-31"), usage: { [yt]: 1_500_000 } },
        ];

        renderApp(<StatsRow usage={usage} />);

        expect(screen.getByLabelText("+50% vs. yesterday").textContent).toContain("+50%");
        expect(screen.getByLabelText("-37% vs. previous 7 days").textContent).toContain("-37%");
        expect(screen.getByLabelText("-35% vs. previous 30 days").textContent).toContain("-35%");
        expect(screen.getAllByText(/^avg .+\/day$/)).toHaveLength(3);
    });

    test("omits trend badges when prior period history is unavailable", () => {
        setSystemTime(new Date(2026, 4, 31, 12, 0, 0));
        const yt = origin("https://www.youtube.com");

        const usage: SiteUsage[] = [{ day: dateKey("2026-05-31"), usage: { [yt]: 2_000_000 } }];

        renderApp(<StatsRow usage={usage} />);

        expect(screen.queryByLabelText(/vs\./)).toBeNull();
        expect(screen.getAllByText(/^avg .+\/day$/)).toHaveLength(3);
    });
});

describe("ScopePage day-to-day navigation", () => {
    test("navigates across populated and empty days and disables next day on today", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const yt = origin("https://www.youtube.com");
        const gh = origin("https://github.com");

        await setAllSiteUsage([
            { day: dateKey("2026-05-18"), usage: { [gh]: 3_000_000 } },
            { day: dateKey("2026-05-20"), usage: { [yt]: 5_000_000 } },
        ]);

        const { user } = renderDashboardRoute("/today");

        await waitFor(() => {
            expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
                formatDate(dateKey("2026-05-20")),
            );
        });
        expect(screen.getByRole("navigation", { name: "Day navigation" })).toBeTruthy();
        expect(
            (screen.getByRole("button", { name: "Next day" }) as HTMLButtonElement).disabled,
        ).toBe(true);

        await user.click(screen.getByRole("link", { name: "Previous day" }));

        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-19");
            expect(screen.getByText("No usage data available.")).toBeTruthy();
        });
        expect(screen.getByRole("navigation", { name: "Day navigation" })).toBeTruthy();
        expect(screen.getByRole("link", { name: "Next day" })).toBeTruthy();

        await user.click(screen.getByRole("link", { name: "Previous day" }));

        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-18");
            expect(screen.getByText("github.com")).toBeTruthy();
        });

        await user.click(screen.getByRole("link", { name: "Next day" }));
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-19");
        });
    });

    test("keeps the table search and sort while stepping days and changing range from the header", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const gh = origin("https://github.com");
        await setAllSiteUsage([
            { day: dateKey("2026-05-19"), usage: { [gh]: 3_000_000 } },
            { day: dateKey("2026-05-20"), usage: { [gh]: 5_000_000 } },
        ]);

        const { user } = renderDashboardRoute("/2026-05-20?q=git&sort=name");

        await user.click(await screen.findByRole("link", { name: "Previous day" }));
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-19?q=git&sort=name");
        });
        expect(screen.getByRole("searchbox", { name: "Search sites" })).toHaveValue("git");

        await user.click(screen.getByRole("button", { name: "Change range" }));
        await user.click(screen.getByRole("button", { name: "Last 14 days" }));
        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe(
                "/2026-05-07..2026-05-20?q=git&sort=name",
            );
        });
    });

    test.each([
        ["/today", "2026-05-20", "2026-05-20"],
        ["/2026-05-03", "2026-05-03", "2026-05-03"],
        ["/week", "2026-05-14", "2026-05-20"],
        ["/month", "2026-04-21", "2026-05-20"],
        ["/lifetime", "2026-05-14", "2026-05-20"],
        ["/2026-05-01..2026-05-05", "2026-05-01", "2026-05-05"],
        ["/platform/youtube?range=month", "2026-04-21", "2026-05-20"],
    ])(
        "%s changes dates only from the header, prefilled with the current scope",
        async (path, from, to) => {
            setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
            const { user } = renderDashboardRoute(path);

            await user.click(await screen.findByRole("button", { name: "Change range" }));

            expect(screen.getByLabelText("From")).toHaveValue(from);
            expect(screen.getByLabelText("To")).toHaveValue(to);
            expect(screen.queryByRole("combobox", { name: "Date range" })).toBeNull();
        },
    );

    test("renders custom date range scope with Change range picker even when empty", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));

        renderDashboardRoute("/2026-05-01..2026-05-05");

        await waitFor(() => {
            expect(screen.getByText("No usage data available.")).toBeTruthy();
        });
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
            formatDate([dateKey("2026-05-01"), dateKey("2026-05-05")]),
        );
        expect(screen.getByRole("button", { name: "Change range" })).toBeTruthy();
    });
});

describe("CustomDateRangePicker", () => {
    test("navigates via quick presets, validates inverted ranges, and collapses single-day ranges", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const { user } = renderDashboardRoute("/overview");

        await user.click(screen.getByRole("button", { name: "Custom Range" }));

        const fromInput = screen.getByLabelText("From") as HTMLInputElement;
        const toInput = screen.getByLabelText("To") as HTMLInputElement;
        const applyBtn = screen.getByRole("button", { name: "Apply" }) as HTMLButtonElement;

        expect(fromInput.value).toBe("2026-05-14");
        expect(toInput.value).toBe("2026-05-20");
        expect(screen.getByText("7 Days")).toBeTruthy();
        expect(applyBtn.disabled).toBe(false);

        await user.clear(fromInput);
        await user.type(fromInput, "2026-05-25");
        expect(screen.getByRole("alert").textContent).toBe(
            "Start date must be on or before end date",
        );
        expect(applyBtn.disabled).toBe(true);

        await user.clear(toInput);
        await user.type(toInput, "2026-05-26");
        expect(screen.getByRole("alert").textContent).toBe("Dates cannot be in the future");
        expect(applyBtn.disabled).toBe(true);

        await user.clear(fromInput);
        await user.type(fromInput, "2026-05-12");
        await user.clear(toInput);
        await user.type(toInput, "2026-05-12");
        expect(screen.queryByRole("alert")).toBeNull();
        expect(screen.getByText("1 Day")).toBeTruthy();
        expect(applyBtn.disabled).toBe(false);

        await user.click(applyBtn);

        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-05-12");
        });
    });

    test("applies quick presets in one click", async () => {
        setSystemTime(new Date(2026, 4, 20, 12, 0, 0));
        const { user } = renderDashboardRoute("/overview");

        await user.click(screen.getByRole("button", { name: "Custom Range" }));
        await user.click(screen.getByRole("button", { name: "Last month" }));

        await waitFor(() => {
            expect(screen.getByTestId("location").textContent).toBe("/2026-04-01..2026-04-30");
        });
    });
});

describe("PlatformUsage with custom date range query params", () => {
    test("filters watch history and displays formatted range title and badge", async () => {
        const ytIn = toVideoKey("youtube", "inRangeVid1");
        const ytOut = toVideoKey("youtube", "outRangeVid");

        setSystemTime(new Date(2026, 4, 5, 10, 0, 0));
        await addWatchHistory({ [ytIn]: 4_000_000 });

        setSystemTime(new Date(2026, 4, 15, 10, 0, 0));
        await addWatchHistory({ [ytOut]: 9_000_000 });

        await addVideoMetadata({
            type: "youtube",
            mediaId: "inRangeVid1",
            title: "Inside Range Video",
            channelName: "Channel A",
            channelUrl: "https://www.youtube.com/@a",
            thumbnailUrl: "",
        });
        await addVideoMetadata({
            type: "youtube",
            mediaId: "outRangeVid",
            title: "Outside Range Video",
            channelName: "Channel B",
            channelUrl: "https://www.youtube.com/@b",
            thumbnailUrl: "",
        });

        renderDashboardRoute("/platform/youtube?from=2026-05-01&to=2026-05-10");

        const formattedRange = formatDate([dateKey("2026-05-01"), dateKey("2026-05-10")]);
        await waitFor(() => {
            expect(screen.getByText("Inside Range Video")).toBeTruthy();
        });
        expect(screen.queryByText("Outside Range Video")).toBeNull();
        expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(
            `Total Usage (${formattedRange}) on YouTube`,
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
