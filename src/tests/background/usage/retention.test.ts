import { beforeEach, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import type { RetentionDays } from "@app-types/types";
import { toOrigin } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";
import { setRetentionDays } from "@shared/domain/retentionPolicy";
import { getDateKey, shiftDateKey } from "@shared/utils/dateUtils";
import { storage } from "@wxt-dev/storage";

import {
    getAllSiteUsage,
    getAllWatchHistory,
    getVideoMetadataByVideoKey,
    putUsageRecords,
} from "@/db";
import { applyRetentionPolicy } from "@/entrypoints/background/usage/retention";

import { waitFor } from "../../waitFor";
import { setupUsageHarness, startDownloadTracker } from "./helpers";

const { cleanups } = setupUsageHarness();

const TODAY = getDateKey(new Date(2026, 11, 25));
const AGES = [0, 90, 91, 180, 181, 365, 366, 2000];
const SITE = toOrigin("https://example.com")!;
const videoOfAge = (age: number) => toVideoKey("youtube", `video-${age}`);
const REWATCHED = toVideoKey("youtube", "rewatched");

async function seedUsage() {
    const days = AGES.map((age) => ({ age, day: shiftDateKey(TODAY, -age) }));
    await putUsageRecords({
        siteUsage: days.map(({ day }) => ({ day, usage: { [SITE]: 1_000 } })),
        watchHistory: days.map(({ age, day }) => ({
            day,
            videos: { [videoOfAge(age)]: 500, [REWATCHED]: 500 },
        })),
        videoMetadata: [...AGES.map((age) => videoOfAge(age)), REWATCHED].map((videoKey) => ({
            videoKey,
            type: "youtube",
            title: videoKey,
            channelName: "",
            channelUrl: "",
            thumbnailUrl: "",
        })),
    });
}

async function expectStoredAges(ages: number[]) {
    const days = ages.map((age) => shiftDateKey(TODAY, -age)).toSorted();
    const siteUsage = await getAllSiteUsage();
    const watchHistory = await getAllWatchHistory();
    const metadata = await getVideoMetadataByVideoKey([...AGES.map(videoOfAge), REWATCHED]);
    expect(siteUsage.map(({ day }) => day)).toEqual(days);
    expect(watchHistory.map(({ day }) => day)).toEqual(days);
    expect(metadata.map(({ videoKey }) => videoKey).toSorted()).toEqual(
        [...ages.map(videoOfAge), REWATCHED].toSorted(),
    );
}

beforeEach(async () => {
    setSystemTime(new Date(2026, 11, 25, 12));
    await seedUsage();
});

describe("retention policy", () => {
    test("keeps everything when no period was ever chosen", async () => {
        await startDownloadTracker(cleanups).tracker.applyRetention();

        await expectStoredAges(AGES);
    });

    test.each([0, 1, 30, -90, "90", true, {}])(
        "keeps everything when the stored period is %p",
        async (stored) => {
            await storage.setItem("local:usageRetentionDays", stored);

            await startDownloadTracker(cleanups).tracker.applyRetention();

            await expectStoredAges(AGES);
        },
    );

    test.each<{ days: RetentionDays; kept: number[] }>([
        { days: 90, kept: [0, 90] },
        { days: 180, kept: [0, 90, 91, 180] },
        { days: 365, kept: [0, 90, 91, 180, 181, 365] },
    ])("$days days deletes only older usage, history and titles", async ({ days, kept }) => {
        await setRetentionDays(days);

        await startDownloadTracker(cleanups).tracker.applyRetention();

        await expectStoredAges(kept);
    });

    test("keeps everything after the period is set back to never", async () => {
        await setRetentionDays(90);
        await setRetentionDays(null);

        await startDownloadTracker(cleanups).tracker.applyRetention();

        await expectStoredAges(AGES);
    });

    test("choosing a period deletes older usage at once, and choosing never deletes nothing", async () => {
        startDownloadTracker(cleanups);

        await setRetentionDays(365);
        await waitFor(() => expectStoredAges([0, 90, 91, 180, 181, 365]));

        await setRetentionDays(null);
        await new Promise((resolve) => setTimeout(resolve, 20));
        await expectStoredAges([0, 90, 91, 180, 181, 365]);
    });

    test("a stopped tracker deletes nothing when a period is chosen", async () => {
        const { stop } = startDownloadTracker(cleanups);
        stop();

        await setRetentionDays(90);
        await new Promise((resolve) => setTimeout(resolve, 20));

        await expectStoredAges(AGES);
    });

    test("an imported backup keeps only the days inside the period", async () => {
        await setRetentionDays(90);
        const { tracker } = startDownloadTracker(cleanups);
        const backup = [5, 200].map((age) => ({
            day: shiftDateKey(TODAY, -age),
            usage: { [SITE]: 7_000 },
        }));

        await tracker.importUsage(JSON.stringify(backup));

        expect(await getAllSiteUsage()).toEqual([backup[0]!]);
    });

    test("does not depend on the browser's download list", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleError.mockRestore());
        await setRetentionDays(90);
        const { controller, tracker } = startDownloadTracker(cleanups);
        controller.api.search = () => Promise.reject(new Error("downloads unavailable"));

        await tracker.applyRetention();

        await expectStoredAges([0, 90]);
    });

    test("the period stays on this device, because a synced one would delete history on others", async () => {
        await setRetentionDays(90);

        expect(await storage.getItem<number>("local:usageRetentionDays")).toBe(90);
        expect(await storage.snapshot("sync")).toEqual({});
    });

    test("logs a failed run instead of rejecting", async () => {
        const consoleError = spyOn(console, "error").mockImplementation(() => {});
        await setRetentionDays(90);
        const failure = new Error("database unavailable");

        await applyRetentionPolicy(() => Promise.reject(failure));

        expect(consoleError).toHaveBeenCalledWith(
            "Failed to delete usage past the retention period:",
            failure,
        );
        consoleError.mockRestore();
    });
});
