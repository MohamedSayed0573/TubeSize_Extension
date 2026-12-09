import { afterEach, describe, expect, jest, setSystemTime, spyOn, test } from "bun:test";

import { toOrigin } from "@shared/domain/domain";
import { getDateKey, getNextLocalMidnightMs } from "@shared/utils/dateUtils";
import { fakeBrowser } from "@webext-core/fake-browser";
import { storage } from "@wxt-dev/storage";

import { addSiteUsage, clearDatabaseData } from "@/db";
import {
    METADATA_BACKFILL_ALARM,
    METADATA_BACKFILL_PERIOD_MINUTES,
    MIDNIGHT_BADGE_ALARM,
    scheduleMidnightBadgeRollover,
    setupBackgroundLifecycle,
} from "@/entrypoints/background/lifecycle";

import { waitFor } from "../waitFor";

function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

const cleanups: Array<() => void> = [];

afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()?.();
    setSystemTime();
    fakeBrowser.reset();
    await clearDatabaseData();
});

describe("scheduleMidnightBadgeRollover", () => {
    test("creates the midnight alarm targeting the next local calendar day", async () => {
        const now = new Date(2026, 5, 10, 16, 45, 0);

        const when = await scheduleMidnightBadgeRollover(now);
        const alarm = await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM);

        expect(when).toBe(getNextLocalMidnightMs(now));
        expect(alarm?.name).toBe(MIDNIGHT_BADGE_ALARM);
        expect(alarm?.scheduledTime).toBe(when);
        expect<string>(getDateKey(new Date(when))).toBe("2026-06-11");
    });
});

describe("setupBackgroundLifecycle", () => {
    test("refreshes the badge and schedules the midnight alarm on startup and install", async () => {
        setSystemTime(new Date(2026, 5, 10, 9, 0, 0));
        await addSiteUsage({ [origin("https://example.com")]: 250_000 });

        setupBackgroundLifecycle();

        await fakeBrowser.runtime.onStartup.trigger();
        await waitFor(async () => {
            expect((await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM))?.scheduledTime).toBe(
                getNextLocalMidnightMs(new Date(2026, 5, 10, 9, 0, 0)),
            );
        });

        expect(await fakeBrowser.action.getBadgeText({})).toBe("250K");

        await fakeBrowser.action.setBadgeText({ text: "STALE" });
        setSystemTime(new Date(2026, 5, 10, 18, 0, 0));

        await fakeBrowser.runtime.onInstalled.trigger({
            reason: "update",
            previousVersion: "3.0.3",
        });
        await waitFor(async () => {
            expect(await fakeBrowser.action.getBadgeText({})).toBe("250K");
        });
        await waitFor(async () => {
            expect((await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM))?.scheduledTime).toBe(
                getNextLocalMidnightMs(new Date(2026, 5, 10, 18, 0, 0)),
            );
        });
    });

    test("clears media cache on install/update and runs migrations on update before refreshing badge", async () => {
        setSystemTime(new Date(2026, 5, 10, 12, 0, 0));
        await storage.setItem("local:youtube:dQw4w9WgXcQ", { expiresAt: Date.now() + 60_000 });
        await storage.setItem("sync:qualityIds", [399]);

        const snapshotsAtRefresh: Array<{ cache: unknown; legacyQualityIds: unknown }> = [];
        const refreshBadge = jest.fn(async () => {
            snapshotsAtRefresh.push({
                cache: await storage.getItem("local:youtube:dQw4w9WgXcQ"),
                legacyQualityIds: await storage.getItem("sync:qualityIds"),
            });
        });

        setupBackgroundLifecycle({ refreshBadge });

        await fakeBrowser.runtime.onInstalled.trigger({ reason: "install" });
        await waitFor(() => {
            expect(refreshBadge).toHaveBeenCalledTimes(1);
        });
        expect(snapshotsAtRefresh[0]).toEqual({ cache: null, legacyQualityIds: [399] });

        await storage.setItem("local:youtube:dQw4w9WgXcQ", { expiresAt: Date.now() + 60_000 });
        await fakeBrowser.runtime.onInstalled.trigger({
            reason: "update",
            previousVersion: "3.0.2",
        });
        await waitFor(() => {
            expect(refreshBadge).toHaveBeenCalledTimes(2);
        });
        expect(snapshotsAtRefresh[1]).toEqual({ cache: null, legacyQualityIds: null });
    });

    test("clears yesterday's stale badge on midnight rollover alarm and reschedules for the following day", async () => {
        setSystemTime(new Date(2026, 5, 10, 23, 55, 0));
        await addSiteUsage({ [origin("https://example.com")]: 500_000 });

        setupBackgroundLifecycle();

        await fakeBrowser.runtime.onStartup.trigger();
        await waitFor(async () => {
            expect(await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM)).toBeDefined();
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("500K");

        const firstAlarm = await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM);
        expect(firstAlarm).toBeDefined();

        await fakeBrowser.alarms.onAlarm.trigger({
            name: "unrelated-alarm",
            scheduledTime: Date.now(),
            persistAcrossSessions: true,
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("500K");

        const rolloverInstant = new Date(firstAlarm!.scheduledTime);
        setSystemTime(rolloverInstant);
        await fakeBrowser.alarms.onAlarm.trigger(firstAlarm!);
        await waitFor(async () => {
            expect((await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM))?.scheduledTime).toBe(
                getNextLocalMidnightMs(rolloverInstant),
            );
        });

        expect(await fakeBrowser.action.getBadgeText({})).toBe("");
        const nextAlarm = await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM);
        expect<string>(getDateKey(new Date(nextAlarm!.scheduledTime))).toBe("2026-06-12");
    });

    test("schedules and runs the metadata back-fill independently of badge rollover", async () => {
        setSystemTime(new Date(2026, 5, 10, 9, 0, 0));
        await addSiteUsage({ [origin("https://example.com")]: 250_000 });

        const backfillMetadata = jest.fn(async () => undefined);
        setupBackgroundLifecycle({ backfillMetadata });

        await fakeBrowser.runtime.onStartup.trigger();
        await waitFor(() => {
            expect(backfillMetadata).toHaveBeenCalledTimes(1);
        });

        const alarm = await fakeBrowser.alarms.get(METADATA_BACKFILL_ALARM);
        expect(alarm?.name).toBe(METADATA_BACKFILL_ALARM);
        expect(alarm?.periodInMinutes).toBe(METADATA_BACKFILL_PERIOD_MINUTES);
        await waitFor(async () => {
            expect(await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM)).toBeDefined();
        });
        expect(await fakeBrowser.action.getBadgeText({})).toBe("250K");

        await fakeBrowser.alarms.onAlarm.trigger({
            name: METADATA_BACKFILL_ALARM,
            scheduledTime: Date.now(),
            persistAcrossSessions: true,
        });
        await waitFor(() => {
            expect(backfillMetadata).toHaveBeenCalledTimes(2);
        });

        await fakeBrowser.alarms.onAlarm.trigger({
            name: MIDNIGHT_BADGE_ALARM,
            scheduledTime: Date.now(),
            persistAcrossSessions: true,
        });
        await waitFor(async () => {
            expect((await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM))?.scheduledTime).toBe(
                getNextLocalMidnightMs(new Date(2026, 5, 10, 9, 0, 0)),
            );
        });
    });

    test("still reschedules the next midnight alarm when badge refresh fails", async () => {
        const consoleErrorSpy = spyOn(console, "error").mockImplementation(() => {});
        cleanups.push(() => consoleErrorSpy.mockRestore());

        const currentNow = new Date(2026, 5, 10, 23, 59, 0);
        setSystemTime(currentNow);
        const refreshBadge = jest.fn(async () => {
            throw new Error("action API unavailable");
        });

        setupBackgroundLifecycle({
            refreshBadge,
        });

        await fakeBrowser.alarms.onAlarm.trigger({
            name: MIDNIGHT_BADGE_ALARM,
            scheduledTime: currentNow.getTime(),
            persistAcrossSessions: true,
        });
        await waitFor(async () => {
            expect((await fakeBrowser.alarms.get(MIDNIGHT_BADGE_ALARM))?.scheduledTime).toBe(
                getNextLocalMidnightMs(currentNow),
            );
        });

        expect(refreshBadge).toHaveBeenCalledTimes(1);
        expect(consoleErrorSpy).toHaveBeenCalledWith(
            "Failed to refresh usage badge:",
            expect.any(Error),
        );
    });
});
