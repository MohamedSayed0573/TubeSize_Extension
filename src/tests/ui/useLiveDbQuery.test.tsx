import { afterEach, beforeEach, describe, expect, jest, setSystemTime, test } from "bun:test";

import { scopeDepKey, useCurrentDateKey, useLiveDbQuery } from "@hooks/useLiveDbQuery";
import { usePlatformWatchReport } from "@hooks/useUsage";
import { toOrigin } from "@shared/domain/domain";
import { toVideoKey } from "@shared/domain/platformUrl";
import { toDateKey } from "@shared/utils/dateUtils";

import {
    addSiteUsage,
    addVideoMetadata,
    addWatchHistory,
    clearDatabaseData,
    getSiteUsage,
} from "@/db";

import { act, fireEvent, renderAppHook, waitFor } from "../render";

function requireDateKey(value: string) {
    const key = toDateKey(value);
    if (!key) throw new Error(`Expected valid DateKey: ${value}`);
    return key;
}

function requireOrigin(url: string) {
    const origin = toOrigin(url);
    if (!origin) throw new Error(`Expected valid Origin: ${url}`);
    return origin;
}

describe("scopeDepKey midnight rollover", () => {
    test("invalidates relative range keys when the calendar day advances", () => {
        const day1 = requireDateKey("2026-05-15");
        const day2 = requireDateKey("2026-05-16");

        for (const range of ["today", "week", "month"] as const) {
            const before = scopeDepKey({ type: "range", range }, day1);
            const after = scopeDepKey({ type: "range", range }, day2);
            expect(before).not.toBe(after);
        }
    });

    test("keeps lifetime, unbounded, explicit date, and custom range keys stable across midnight", () => {
        const day1 = requireDateKey("2026-05-15");
        const day2 = requireDateKey("2026-05-16");
        const fixedDate = requireDateKey("2026-05-01");
        const fixedEnd = requireDateKey("2026-05-10");

        expect(scopeDepKey(undefined, day1)).toBe(scopeDepKey(undefined, day2));
        expect(scopeDepKey({ type: "range", range: "lifetime" }, day1)).toBe(
            scopeDepKey({ type: "range", range: "lifetime" }, day2),
        );
        expect(scopeDepKey({ type: "date", date: fixedDate }, day1)).toBe(
            scopeDepKey({ type: "date", date: fixedDate }, day2),
        );
        expect(scopeDepKey({ type: "custom", from: fixedDate, to: fixedEnd }, day1)).toBe(
            "custom:2026-05-01..2026-05-10",
        );
        expect(scopeDepKey({ type: "custom", from: fixedDate, to: fixedEnd }, day1)).toBe(
            scopeDepKey({ type: "custom", from: fixedDate, to: fixedEnd }, day2),
        );
    });
});

describe("useLiveDbQuery and useCurrentDateKey React hooks", () => {
    beforeEach(async () => {
        await clearDatabaseData();
    });

    afterEach(async () => {
        setSystemTime();
        await clearDatabaseData();
    });

    test("useCurrentDateKey updates rendered DateKey on visibilitychange after midnight", () => {
        setSystemTime(new Date(2026, 4, 15, 23, 55, 0));

        const { result } = renderAppHook(() => useCurrentDateKey());
        expect(result.current).toBe(requireDateKey("2026-05-15"));

        setSystemTime(new Date(2026, 4, 16, 0, 5, 0));
        Object.defineProperty(document, "visibilityState", {
            value: "visible",
            configurable: true,
        });

        fireEvent(document, new Event("visibilitychange"));

        expect(result.current).toBe(requireDateKey("2026-05-16"));
    });

    test("useCurrentDateKey advances at each local midnight while the tab stays visible", () => {
        jest.useFakeTimers({ now: new Date(2026, 4, 15, 23, 59, 0) });
        try {
            const { result } = renderAppHook(() => useCurrentDateKey());

            act(() => {
                jest.advanceTimersByTime(30_000);
            });
            expect(result.current).toBe(requireDateKey("2026-05-15"));

            act(() => {
                jest.advanceTimersByTime(60_000);
            });
            expect(result.current).toBe(requireDateKey("2026-05-16"));

            act(() => {
                jest.advanceTimersByTime(24 * 60 * 60_000);
            });
            expect(result.current).toBe(requireDateKey("2026-05-17"));
        } finally {
            jest.useRealTimers();
        }
    });

    test("useLiveDbQuery settles from pending and updates reactively when IndexedDB changes", async () => {
        setSystemTime(new Date(2026, 4, 15, 12, 0, 0));
        const day = requireDateKey("2026-05-15");
        const yt = requireOrigin("https://www.youtube.com");

        const { result } = renderAppHook(() => useLiveDbQuery(() => getSiteUsage(day), [day]));

        await waitFor(() => {
            expect(result.current.isPending).toBe(false);
        });
        expect(result.current.data?.usage[yt] ?? 0).toBe(0);

        await act(async () => {
            await addSiteUsage({ [yt]: 12_345 });
        });

        await waitFor(() => {
            expect(result.current.data?.usage[yt]).toBe(12_345);
        });
    });

    test("usePlatformWatchReport reacts to both watchHistory and videoMetaData updates", async () => {
        setSystemTime(new Date(2026, 4, 15, 12, 0, 0));
        const videoKey = toVideoKey("youtube", "dQw4w9WgXcQ");

        const { result } = renderAppHook(() =>
            usePlatformWatchReport("youtube", { type: "range", range: "lifetime" }),
        );

        await waitFor(() => {
            expect(result.current.isPending).toBe(false);
        });
        expect(result.current.data).toEqual([]);

        await act(async () => {
            await addWatchHistory({ [videoKey]: 5_000 });
        });

        await waitFor(() => {
            expect(result.current.data?.[0]).toMatchObject({ title: undefined, usage: 5_000 });
        });

        await act(async () => {
            await addVideoMetadata({
                type: "youtube",
                mediaId: "dQw4w9WgXcQ",
                title: "Loaded Title",
                channelName: "Channel",
                channelUrl: "https://www.youtube.com/@channel",
                thumbnailUrl: "",
            });
        });

        await waitFor(() => {
            expect(result.current.data?.[0]).toMatchObject({
                title: "Loaded Title",
                usage: 5_000,
            });
        });
    });
});
