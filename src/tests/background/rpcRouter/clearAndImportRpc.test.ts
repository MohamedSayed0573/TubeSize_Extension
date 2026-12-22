import { describe, expect, test } from "bun:test";

import { toOrigin } from "@shared/domain/domain";

import { addSiteUsage, getAllSiteUsage } from "@/db";
import { sendBackgroundMessage } from "@/messaging";

import { setupRpcRouterHarness } from "./helpers";

const { ensureRpcRouterAttached } = setupRpcRouterHarness();

const EXAMPLE = toOrigin("https://example.com")!;

describe("clearUsage and importUsage RPCs", () => {
    test("import replaces stored usage, reports validation errors, and clear empties it", async () => {
        ensureRpcRouterAttached();
        await addSiteUsage({ [EXAMPLE]: 1_000 });
        const imported = [{ day: "2026-05-20", usage: { [EXAMPLE]: 5_000 } }];

        expect(
            await sendBackgroundMessage("importUsage", { jsonText: JSON.stringify(imported) }),
        ).toEqual({ success: true, data: null });
        expect(JSON.stringify(await getAllSiteUsage())).toBe(JSON.stringify(imported));

        expect(await sendBackgroundMessage("importUsage", { jsonText: '{"bad":true}' })).toEqual({
            success: false,
            message: expect.stringContaining("expected array"),
        });
        expect(await getAllSiteUsage()).toHaveLength(1);

        expect(await sendBackgroundMessage("clearUsage", undefined)).toEqual({
            success: true,
            data: null,
        });
        expect(await getAllSiteUsage()).toEqual([]);
    });
});
