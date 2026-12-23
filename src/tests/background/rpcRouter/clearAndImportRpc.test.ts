import { expect, test } from "bun:test";

import type { UsageDeletion } from "@app-types/types";
import { getDateKey } from "@shared/utils/dateUtils";

import { getAllSiteUsage } from "@/db";
import { sendBackgroundMessage } from "@/messaging";

import { setupRpcRouterHarness } from "./helpers";

const { ensureRpcRouterAttached, setSenderFrameUrl } = setupRpcRouterHarness();

test("only extension pages can import, delete or clear usage", async () => {
    ensureRpcRouterAttached();
    const day = getDateKey(new Date("2026-05-20T12:00:00"));
    const deletion: UsageDeletion = { type: "dates", from: day, to: day };
    const jsonText = '[{"day":"2026-05-20","usage":{"https://example.com":5000}}]';

    setSenderFrameUrl("https://example.com/page");
    expect((await sendBackgroundMessage("importUsage", { jsonText })).success).toBe(false);
    expect(await getAllSiteUsage()).toEqual([]);

    setSenderFrameUrl("chrome-extension://tubesize/dashboard.html");
    expect((await sendBackgroundMessage("importUsage", { jsonText })).success).toBe(true);

    setSenderFrameUrl("https://example.com/page");
    expect((await sendBackgroundMessage("deleteUsage", deletion)).success).toBe(false);
    expect((await sendBackgroundMessage("clearUsage", undefined)).success).toBe(false);
    expect(await getAllSiteUsage()).toHaveLength(1);

    setSenderFrameUrl("chrome-extension://tubesize/dashboard.html");
    expect((await sendBackgroundMessage("clearUsage", undefined)).success).toBe(true);
    expect(await getAllSiteUsage()).toEqual([]);
});
