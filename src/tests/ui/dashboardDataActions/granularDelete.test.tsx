import { describe, expect, setSystemTime, spyOn, test } from "bun:test";

import PlatformUsage from "@pages/dashboard/platform/platformUsage";
import ScopePage from "@pages/dashboard/scope/scopePage";
import SiteDetailPage from "@pages/dashboard/scope/siteDetailPage";
import { toVideoKey } from "@shared/domain/platformUrl";
import { fakeBrowser } from "@webext-core/fake-browser";
import { MemoryRouter, Route, Routes } from "react-router";

import { refreshUsageBadge } from "@/badge";
import {
    addVideoMetadata,
    commitUsageBatch,
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
} from "@/db";
import { t } from "@/i18n/t";

import { renderApp, screen, waitFor } from "../../render";
import { dateKey, origin, setupDashboardDataActionsHarness } from "./helpers";

const { spies } = setupDashboardDataActionsHarness();

const yt = origin("https://www.youtube.com");
const github = origin("https://github.com");
const videoA = toVideoKey("youtube", "aaaaaaaaaaa");
const videoB = toVideoKey("youtube", "bbbbbbbbbbb");

async function seed() {
    setSystemTime(new Date("2026-05-19T12:00:00"));
    await commitUsageBatch({
        origins: { [yt]: 1_000_000, [github]: 500 },
        videos: { [videoA]: 900 },
    });
    setSystemTime(new Date("2026-05-20T12:00:00"));
    await commitUsageBatch({
        origins: { [yt]: 2_000_000 },
        videos: { [videoA]: 1_500, [videoB]: 700 },
    });
    for (const mediaId of ["aaaaaaaaaaa", "bbbbbbbbbbb"]) {
        await addVideoMetadata({
            type: "youtube",
            mediaId,
            title: `Video ${mediaId}`,
            channelName: "",
            channelUrl: "",
            thumbnailUrl: "https://i.ytimg.com/vi/x/hqdefault.jpg",
        });
    }
    await refreshUsageBadge();
}

function renderAt(path: string, routePath: string, element: React.ReactElement) {
    return renderApp(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path={routePath} element={element} />
            </Routes>
        </MemoryRouter>,
        { providers: "query" },
    );
}

describe("granular data deletion", () => {
    test("site detail page deletes that site across all days after confirmation, keeping watch history", async () => {
        await seed();
        expect(await fakeBrowser.action.getBadgeText({})).toBe("2M");
        const { user } = renderAt("/site/youtube.com", "/site/:siteName", <SiteDetailPage />);

        const trigger = await screen.findByRole("button", { name: t("dashboard_deleteSiteData") });
        await user.click(trigger);
        expect(
            await screen.findByText(t("dashboard_deleteSiteWarning", ["youtube.com"])),
        ).toBeInTheDocument();
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(async () => {
            expect(await getAllSiteUsage()).toEqual([
                { day: dateKey("2026-05-19"), usage: { [github]: 500 } },
            ]);
        });
        expect(await getAllWatchHistory()).toHaveLength(2);
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("");
        });
        expect(await screen.findByText(t("dashboard_noUsage"))).toBeInTheDocument();
    });

    test("date page offers day deletion and removes site usage, watch history, and orphaned metadata", async () => {
        await seed();
        const { user } = renderAt("/2026-05-20", "/:date", <ScopePage />);

        await user.click(await screen.findByRole("button", { name: t("dashboard_deleteDayData") }));
        expect(
            await screen.findByText(t("dashboard_deleteDayWarning", ["2026-05-20"])),
        ).toBeInTheDocument();
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(async () => {
            expect(await getAllSiteUsage()).toHaveLength(1);
        });
        expect(await getAllWatchHistory()).toEqual([
            { day: dateKey("2026-05-19"), videos: { [videoA]: 900 } },
        ]);
        expect(await getVideoMetadataByVideoKey(videoA)).toBeDefined();
        expect(await getVideoMetadataByVideoKey(videoB)).toBeUndefined();
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("");
        });
    });

    test("a day with only watched videos left can still be deleted", async () => {
        setSystemTime(new Date("2026-05-20T12:00:00"));
        await commitUsageBatch({ origins: {}, videos: { [videoA]: 900 } });
        const { user } = renderAt("/2026-05-20", "/:date", <ScopePage />);

        await user.click(await screen.findByRole("button", { name: t("dashboard_deleteDayData") }));
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(async () => {
            expect(await getAllWatchHistory()).toEqual([]);
        });
    });

    test("range pages do not offer day deletion", async () => {
        await seed();
        renderAt("/lifetime", "/:date", <ScopePage />);

        expect(await screen.findByText("youtube.com")).toBeInTheDocument();
        expect(await screen.findByRole("link", { name: /YouTube/ })).toBeInTheDocument();
        expect(
            screen.queryByRole("button", { name: t("dashboard_deleteDayData") }),
        ).not.toBeInTheDocument();
    });

    test("platform video row deletes only that day's entry for the video", async () => {
        await seed();
        const { user } = renderAt(
            "/platform/youtube?date=2026-05-20",
            "/platform/:platformId",
            <PlatformUsage />,
        );

        const deleteButtons = await screen.findAllByRole("button", {
            name: t("dashboard_deleteVideo"),
        });
        expect(deleteButtons).toHaveLength(2);
        await user.click(deleteButtons[0]!);
        const warning = await screen.findByText(/2026-05-20/, {
            selector: "[data-slot='alert-dialog-description']",
        });
        const deletedTitle = ["Video aaaaaaaaaaa", "Video bbbbbbbbbbb"].find((title) =>
            warning.textContent.includes(title),
        );
        expect(deletedTitle).toBeDefined();
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(() => {
            expect(
                screen.getAllByRole("button", { name: t("dashboard_deleteVideo") }),
            ).toHaveLength(1);
        });
        const remaining = await getAllWatchHistory();
        const day20 = remaining.find((record) => record.day === dateKey("2026-05-20"));
        expect(Object.keys(day20?.videos ?? {})).toHaveLength(1);
        expect(remaining.find((record) => record.day === dateKey("2026-05-19"))).toEqual({
            day: dateKey("2026-05-19"),
            videos: { [videoA]: 900 },
        });
        expect(await getAllSiteUsage()).toHaveLength(2);
    });

    test("logs failures and re-enables the trigger", async () => {
        await seed();
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        spies.push(
            consoleErrorSpy,
            spyOn(IDBObjectStore.prototype, "delete").mockImplementation(() => {
                throw new Error("delete failed");
            }),
        );
        const { user } = renderAt("/2026-05-20", "/:date", <ScopePage />);

        const trigger = await screen.findByRole("button", { name: t("dashboard_deleteDayData") });
        await user.click(trigger);
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(() => {
            expect(consoleErrorSpy).toHaveBeenCalledWith(
                "Failed to delete usage data:",
                expect.objectContaining({ message: expect.stringContaining("delete failed") }),
            );
        });
        await waitFor(() => {
            expect(trigger).toBeEnabled();
        });
        expect(trigger).toBeInTheDocument();
        expect(await getAllSiteUsage()).toHaveLength(2);
    });
});
