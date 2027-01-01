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
    setAllSiteUsage,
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

describe("selective deletion", () => {
    test("site detail page deletes that site across all days after confirmation, keeping watch history", async () => {
        await seed();
        await commitUsageBatch({
            origins: { [origin("https://music.youtube.com")]: 10 },
            videos: {},
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("2M");
        const { user } = renderAt("/site/youtube.com", "/site/:siteName", <SiteDetailPage />);

        const trigger = await screen.findByRole("button", { name: t("dashboard_deleteData") });
        await user.click(trigger);
        expect(
            await screen.findByText(t("dashboard_deleteSiteWarning", ["youtube.com"])),
        ).toBeInTheDocument();
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(async () => {
            expect(await getAllSiteUsage()).toEqual([
                { day: dateKey("2026-05-19"), usage: { [github]: 500 }, uploads: {} },
            ]);
        });
        expect(await getAllWatchHistory()).toHaveLength(2);
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("");
        });
        expect(await screen.findByText(t("dashboard_noUsage"))).toBeInTheDocument();
        expect(trigger).toBeDisabled();
    });

    test("a day with only watched videos left can still be deleted", async () => {
        setSystemTime(new Date("2026-05-20T12:00:00"));
        await commitUsageBatch({ origins: {}, videos: { [videoA]: 900 } });
        const { user } = renderAt("/2026-05-20", "/:date", <ScopePage />);

        await user.click(await screen.findByRole("button", { name: t("dashboard_deleteData") }));
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(async () => {
            expect(await getAllWatchHistory()).toEqual([]);
        });
    });

    test("a day without any usage cannot be deleted", async () => {
        await seed();
        renderAt("/2026-05-01", "/:date", <ScopePage />);

        expect(
            await screen.findByRole("button", { name: t("dashboard_deleteData") }),
        ).toBeDisabled();
    });

    test("week page deletes its seven days and keeps older ones", async () => {
        await setAllSiteUsage(
            ["2026-05-13", "2026-05-14", "2026-05-20"].map((day) => ({
                day: dateKey(day),
                usage: { [github]: 500 },
            })),
        );
        setSystemTime(new Date("2026-05-20T12:00:00"));
        const { user } = renderAt("/week", "/:date", <ScopePage />);

        const trigger = await screen.findByRole("button", {
            name: t("dashboard_deleteData"),
        });
        await user.click(trigger);
        expect(
            await screen.findByText(
                t("dashboard_deleteRangeWarning", ["2026-05-14", "2026-05-20"]),
            ),
        ).toBeInTheDocument();
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(async () => {
            expect(await getAllSiteUsage()).toEqual([
                { day: dateKey("2026-05-13"), usage: { [github]: 500 } },
            ]);
        });
        await waitFor(() => {
            expect(trigger).toBeDisabled();
        });
    });

    test("lifetime page does not offer deletion", async () => {
        await seed();
        renderAt("/lifetime", "/:date", <ScopePage />);

        expect(await screen.findByText("youtube.com")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /delete/i })).not.toBeInTheDocument();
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
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        await waitFor(() => {
            expect(
                screen.getAllByRole("button", { name: t("dashboard_deleteVideo") }),
            ).toHaveLength(1);
        });
    });

    test("a failed delete keeps the data and says so in the dialog", async () => {
        await seed();
        spies.push(
            spyOn(console, "error").mockImplementation(() => {}),
            spyOn(IDBObjectStore.prototype, "delete").mockImplementation(() => {
                throw new Error("delete failed");
            }),
        );
        const { user } = renderAt("/2026-05-20", "/:date", <ScopePage />);

        const trigger = await screen.findByRole("button", { name: t("dashboard_deleteData") });
        await user.click(trigger);
        await user.click(await screen.findByRole("button", { name: t("common_delete") }));

        expect(await screen.findByRole("alert")).toHaveTextContent(t("common_somethingWentWrong"));
        expect(trigger).toBeEnabled();
        expect(await getAllSiteUsage()).toHaveLength(2);
    });
});
