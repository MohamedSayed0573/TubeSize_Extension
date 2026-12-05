import { afterEach, describe, expect, jest, test } from "bun:test";

import { getTrackingEnabled, setTrackingEnabled, watchTrackingEnabled } from "@lib/trackingPolicy";
import { waitFor } from "@testing-library/dom";

import { createBackgroundTrackingPolicy } from "@/entrypoints/background/usage/trackingPolicy";

describe("trackingPolicy", () => {
    const cleanups: Array<() => void> = [];

    afterEach(() => {
        while (cleanups.length > 0) cleanups.pop()?.();
    });

    test("persists trackingEnabled and notifies watchers", async () => {
        const snapshots: boolean[] = [];
        cleanups.push(watchTrackingEnabled((next) => snapshots.push(next)));

        expect(await getTrackingEnabled()).toBe(true);
        await setTrackingEnabled(false);
        expect(await getTrackingEnabled()).toBe(false);
        await waitFor(() => {
            expect(snapshots.at(-1)).toBe(false);
        });
    });

    test("background policy prefers live updates over stale hydration and triggers pause/badge callbacks", async () => {
        let resolveLoad!: (enabled: boolean) => void;
        let listener: ((enabled: boolean) => void) | undefined;
        const onPause = jest.fn(async () => {});
        const refreshBadge = jest.fn(async () => {});

        const policy = createBackgroundTrackingPolicy({
            loadEnabled: () => new Promise<boolean>((r) => (resolveLoad = r)),
            subscribeEnabled: (cb) => {
                listener = cb;
                return () => {
                    listener = undefined;
                };
            },
            onPause,
            refreshBadge,
        });
        cleanups.push(policy.start());

        const pending = policy.ensureLoaded();
        listener?.(false);
        resolveLoad(true);
        expect(await pending).toBe(false);
        expect(policy.isEnabled()).toBe(false);

        listener?.(true);
        await waitFor(() => {
            expect(onPause).toHaveBeenCalledTimes(1);
            expect(refreshBadge).toHaveBeenCalledTimes(2);
        });
    });
});
