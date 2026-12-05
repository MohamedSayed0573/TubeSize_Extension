import { setTimeout as delay } from "node:timers/promises";

import { inspectUiReadiness, type UiReadinessResult } from "../browser";
import {
    clearFirefoxDbAndBadge,
    type FirefoxExtensionSession,
    readFirefoxDbAndBadge,
} from "../firefox/browser";
import { REALTIME_MODULE_WORKER_EXPECTED_BYTES, REALTIME_WS_EXPECTED_BYTES } from "../fixtures";
import { expect, test } from "./firefoxFixtures";

const EXPECTED_USAGE_BYTES = 570_000;
const USAGE_FLUSH_SETTLE_MS = 3_500;

interface FirefoxUiProbeResult extends UiReadinessResult {
    text: string;
}

const FIREFOX_UI_PROBE_EXPR = `(() => {
    const s = (${inspectUiReadiness.toString()})();
    const text = (document.getElementById("root")?.innerText || "").replace(/\\s+/g, " ").trim();
    return { ...s, text };
})()`;

async function probeUiPage(
    session: FirefoxExtensionSession,
    opts: {
        urlSubstring: string;
        tabUrl: string;
        requiredTexts: readonly string[];
        description: string;
    },
): Promise<{ tabId: number; state: FirefoxUiProbeResult }> {
    const tabId = await session.evalBg<number>(
        `(async () => {
            const tab = await browser.tabs.create({ url: browser.runtime.getURL(${JSON.stringify(opts.tabUrl)}) });
            return tab.id;
        })()`,
    );
    let state: FirefoxUiProbeResult | undefined;
    await expect
        .poll(
            async () => {
                state = await session.evalInUrlTarget<FirefoxUiProbeResult>(
                    opts.urlSubstring,
                    FIREFOX_UI_PROBE_EXPR,
                );
                return (
                    (state.textLength > 0 && state.hasErrorBoundary) ||
                    (state.ready &&
                        !state.hasErrorBoundary &&
                        opts.requiredTexts.every((expected) => state!.text.includes(expected)))
                );
            },
            { timeout: 8_000, message: opts.description },
        )
        .toBe(true);

    expect(state?.hasErrorBoundary, `${opts.urlSubstring} rendered error boundary`).toBe(false);
    expect(state?.ready, `${opts.urlSubstring} did not become ready`).toBe(true);
    return { tabId, state: state! };
}

test.describe.serial("TubeSize Firefox MV3 smoke", () => {
    test("firefox-boot-and-perms", async ({ firefoxSession }) => {
        const { addon } = firefoxSession;
        expect(addon.backgroundScriptStatus).toBe("RUNNING");
        expect(addon.warnings ?? []).toEqual([]);

        const perms = await firefoxSession.evalBg<{
            permissions: string[];
            origins: string[];
        }>(`browser.permissions.getAll()`);
        expect(perms.permissions).not.toContain("favicon");
        expect(perms.permissions).not.toContain("webNavigation");
        expect(perms.permissions).not.toContain("downloads");
        for (const required of ["activeTab", "alarms", "scripting", "storage", "webRequest"]) {
            expect(perms.permissions).toContain(required);
        }

        const optionalPermissions = await firefoxSession.evalBg<string[]>(
            `browser.runtime.getManifest().optional_permissions ?? []`,
        );
        expect(optionalPermissions).toContain("downloads");
        expect(perms.origins).toContain("<all_urls>");
    });

    test("usage-tracking", async ({ firefoxSession, page, fixtureTarget }) => {
        await clearFirefoxDbAndBadge(firefoxSession);
        const target = fixtureTarget("fixture:usage-site");
        const origin = new URL(target.url).origin;
        await page.goto(target.url, { waitUntil: "domcontentloaded" });
        await page.locator("#btn-all").click();
        await expect(page.locator("#usage-status")).toContainText("Done: 570000 bytes expected");

        await expect
            .poll(
                async () => {
                    const snap = await readFirefoxDbAndBadge(firefoxSession);
                    return { bytes: snap.todayUsage[origin], badge: snap.badge };
                },
                {
                    timeout: 8_000,
                    message: `todayUsage[${origin}] === ${EXPECTED_USAGE_BYTES} and badge === "570K"`,
                },
            )
            .toEqual({ bytes: EXPECTED_USAGE_BYTES, badge: "570K" });

        const [fileDownload] = await Promise.all([
            page.waitForEvent("download", { timeout: 5_000 }),
            page.locator("#btn-download").click(),
        ]);
        expect(await fileDownload.failure()).toBeNull();
        await expect(page.locator("#usage-status")).toContainText("Download 200000 triggered");

        const [blobDownload] = await Promise.all([
            page.waitForEvent("download", { timeout: 5_000 }),
            page.locator("#btn-blob-download").click(),
        ]);
        expect(await blobDownload.failure()).toBeNull();
        await expect(page.locator("#usage-status")).toContainText("Blob download 100000 triggered");

        await delay(USAGE_FLUSH_SETTLE_MS);
        const snap2 = await readFirefoxDbAndBadge(firefoxSession);
        expect(snap2.todayUsage[origin]).toBe(EXPECTED_USAGE_BYTES);
        expect(snap2.badge).toBe("570K");
    });

    test("realtime-ws-and-worker", async ({ firefoxSession, page, fixtureTarget }) => {
        await clearFirefoxDbAndBadge(firefoxSession);
        const target = fixtureTarget("fixture:realtime-call");
        const origin = new URL(target.url).origin;
        await page.goto(target.url, { waitUntil: "domcontentloaded" });

        await page.locator("#btn-ws").click();
        await expect(page.locator("#ws-status")).toContainText(
            `WebSocket ${REALTIME_WS_EXPECTED_BYTES} done`,
        );

        await page.locator("#btn-module-worker").click();
        await expect(page.locator("#worker-status")).toContainText(
            `Module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES} done`,
        );

        const expectedTotal = REALTIME_WS_EXPECTED_BYTES + REALTIME_MODULE_WORKER_EXPECTED_BYTES;
        await expect
            .poll(async () => (await readFirefoxDbAndBadge(firefoxSession)).todayUsage[origin], {
                timeout: 8_000,
                message: `todayUsage[${origin}] === ${expectedTotal} after WS + module worker`,
            })
            .toBe(expectedTotal);
    });

    test("youtube-vod-content", async ({ page, fixtureTarget }) => {
        const target = fixtureTarget("fixture:youtube-vod");
        await page.goto(target.url, { waitUntil: "load" });
        await page.waitForFunction(
            () => (document.querySelector("video")?.videoHeight ?? 0) > 0,
            undefined,
            { timeout: 10_000 },
        );
        await page.getByRole("button", { name: "Set video 2160p" }).click();

        const toastHost = page.locator("#TubeSize-Toast-Host");
        await expect(toastHost).toBeVisible();
        await expect(toastHost.locator(".container")).toContainText(/\b2160p\b/);
        await expect(toastHost.locator(".container")).toContainText(/\b500\b/);
        await toastHost.getByRole("button", { name: "OK", exact: true }).click();
        await expect(toastHost).toBeHidden();

        await page.getByRole("button", { name: "Open Quality Menu" }).click();
        const badges = page.locator(".ytp-quality-menu .tubesize-quality-menu-panel");
        await expect(badges.first()).toBeVisible();
        expect(await badges.allTextContents()).toEqual(
            expect.arrayContaining([expect.stringContaining("100.92 MB")]),
        );
    });

    test("firefox-ui-pages", async ({ firefoxSession }) => {
        const dash = await probeUiPage(firefoxSession, {
            urlSubstring: "dashboard.html",
            tabUrl: "dashboard.html#/daily",
            requiredTexts: ["TODAY", "LIFETIME"],
            description: "Firefox Dashboard overview settle",
        });
        const popup = await probeUiPage(firefoxSession, {
            urlSubstring: "popup.html",
            tabUrl: "popup.html#/",
            requiredTexts: ["TubeSize", "Settings", "Dashboard"],
            description: "Firefox Popup shell settle",
        });

        await firefoxSession.evalBg(`browser.tabs.remove([${dash.tabId}, ${popup.tabId}])`);
    });
});
