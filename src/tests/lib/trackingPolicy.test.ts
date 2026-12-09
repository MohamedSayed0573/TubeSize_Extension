import { afterEach, describe, expect, test } from "bun:test";

import {
    getTrackingEnabled,
    setTrackingEnabled,
    watchTrackingEnabled,
} from "@shared/domain/trackingPolicy";
import { waitFor } from "@testing-library/dom";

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
});
