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

    test("background policy hydrates once and triggers pause/badge callbacks on toggle", async () => {
        let listener: ((enabled: boolean) => void) | undefined;
        const onPause = jest.fn(async () => {});
        const refreshBadge = jest.fn(async () => {});

        const policy = createBackgroundTrackingPolicy({
            loadEnabled: async () => true,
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

        expect(await policy.ensureLoaded()).toBe(true);

        listener?.(false);
        expect(policy.isEnabled()).toBe(false);

        listener?.(true);
        expect(policy.isEnabled()).toBe(true);

        await waitFor(() => {
            expect(onPause).toHaveBeenCalledTimes(1);
            expect(refreshBadge).toHaveBeenCalledTimes(2);
        });
    });
});
