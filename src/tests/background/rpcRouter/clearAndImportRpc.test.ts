import { expect, test } from "bun:test";

import { getAllSiteUsage } from "@/db";
import { sendBackgroundMessage } from "@/messaging";

import { setupRpcRouterHarness } from "./helpers";

const { ensureRpcRouterAttached, setSenderFrameUrl } = setupRpcRouterHarness();

test("only extension pages can import or clear usage", async () => {
    ensureRpcRouterAttached();
    const jsonText = '[{"day":"2026-05-20","usage":{"https://example.com":5000}}]';

    setSenderFrameUrl("https://example.com/page");
    expect((await sendBackgroundMessage("importUsage", { jsonText })).success).toBe(false);
    expect(await getAllSiteUsage()).toEqual([]);

    setSenderFrameUrl("chrome-extension://tubesize/dashboard.html");
    expect((await sendBackgroundMessage("importUsage", { jsonText })).success).toBe(true);

    setSenderFrameUrl("https://example.com/page");
    expect((await sendBackgroundMessage("clearUsage", undefined)).success).toBe(false);
    expect(await getAllSiteUsage()).toHaveLength(1);

    setSenderFrameUrl("chrome-extension://tubesize/dashboard.html");
    expect((await sendBackgroundMessage("clearUsage", undefined)).success).toBe(true);
    expect(await getAllSiteUsage()).toEqual([]);
});
