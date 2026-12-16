import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import {
    clearMediaCacheKeys,
    readMediaCacheKeys,
    readPageSummary,
    resolveTargetUrl,
    waitForSettle,
} from "../browser";
import { REALTIME_MODULE_WORKER_EXPECTED_BYTES, REALTIME_WS_EXPECTED_BYTES } from "../fixtures";
import { applySeed, inspectDb } from "../seed";
import { expect, test } from "./chromiumFixtures";

interface ExportedUsageDay {
    day?: unknown;
    usage?: unknown;
}

interface QualityMenuAudit {
    badges: Record<string, string | null>;
    premiumHasBadge: boolean;
    autoHasBadge: boolean;
}

const EXPECTED_USAGE_BYTES = 570_000;
const USAGE_FLUSH_SETTLE_MS = 3_500;

let lastTrackedSiteLeftAt = 0;

test.describe.serial("TubeSize Chromium MV3 smoke", () => {
    test("usage-tracking", async ({
        mainPage,
        serviceWorker,
        fixtureTarget,
        navigateMainPage,
        getBadgeText,
    }) => {
        await applySeed(serviceWorker, "empty");
        await serviceWorker.evaluate(async () => {
            await chrome.action.setBadgeText({ text: "" });
            await chrome.storage.sync.set({
                language: "en",
                advancedView: false,
                toasterEnabled: true,
                toasterThreshold: 500,
            });
        });

        const target = fixtureTarget("fixture:usage-site");
        const origin = new URL(target.url).origin;
        await navigateMainPage(target);

        await mainPage.locator("#btn-all").click();
        await expect(mainPage.locator("#usage-status")).toContainText(
            "Done: 570000 bytes expected",
        );

        await expect
            .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin], {
                timeout: 8_000,
                message: `todayUsage[${origin}] === ${EXPECTED_USAGE_BYTES}`,
            })
            .toBe(EXPECTED_USAGE_BYTES);

        await expect
            .poll(getBadgeText, { timeout: 4_000, message: 'toolbar badge text === "570K"' })
            .toBe("570K");

        const [fileDownload] = await Promise.all([
            mainPage.waitForEvent("download", { timeout: 5_000 }),
            mainPage.locator("#btn-download").click(),
        ]);
        expect(await fileDownload.failure()).toBeNull();
        await expect(mainPage.locator("#usage-status")).toContainText("Download 200000 triggered");

        const [blobDownload] = await Promise.all([
            mainPage.waitForEvent("download", { timeout: 5_000 }),
            mainPage.locator("#btn-blob-download").click(),
        ]);
        expect(await blobDownload.failure()).toBeNull();
        await expect(mainPage.locator("#usage-status")).toContainText(
            "Blob download 100000 triggered",
        );

        await delay(USAGE_FLUSH_SETTLE_MS);

        const dbAfterDownloads = await inspectDb(serviceWorker);
        expect(
            dbAfterDownloads.todayUsage[origin],
            "Optional downloads permission is not granted, so file and blob downloads must not be counted",
        ).toBe(EXPECTED_USAGE_BYTES);
        expect(await getBadgeText()).toBe("570K");
    });

    test("realtime-call", async ({
        mainPage,
        serviceWorker,
        fixtureTarget,
        navigateMainPage,
        getBadgeText,
    }) => {
        await applySeed(serviceWorker, "empty");
        await serviceWorker.evaluate(async () => {
            await chrome.action.setBadgeText({ text: "" });
        });

        const target = fixtureTarget("fixture:realtime-call");
        const origin = new URL(target.url).origin;
        await navigateMainPage(target);

        await mainPage.locator("#btn-ws").click();
        await expect(mainPage.locator("#ws-status")).toContainText(
            `WebSocket ${REALTIME_WS_EXPECTED_BYTES} done`,
        );
        await expect
            .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin], {
                timeout: 8_000,
                message: `todayUsage[${origin}] === ${REALTIME_WS_EXPECTED_BYTES} after WebSocket`,
            })
            .toBe(REALTIME_WS_EXPECTED_BYTES);

        const expectedAfterWorker =
            REALTIME_WS_EXPECTED_BYTES + REALTIME_MODULE_WORKER_EXPECTED_BYTES;
        await mainPage.locator("#btn-module-worker").click();
        await expect(mainPage.locator("#worker-status")).toContainText(
            `Module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES} done`,
        );
        await expect
            .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin], {
                timeout: 8_000,
                message: `todayUsage[${origin}] === ${expectedAfterWorker} after module worker`,
            })
            .toBe(expectedAfterWorker);

        await mainPage.locator("#btn-webrtc").click();
        await expect(mainPage.locator("#webrtc-status")).toContainText("WebRTC call done:", {
            timeout: 15_000,
        });
        const expectedRtcBytes = Number(
            await mainPage.locator("#webrtc-status").getAttribute("data-rtc-bytes"),
        );
        expect(expectedRtcBytes).toBeGreaterThanOrEqual(150_000);

        const minRtcBytes = Math.floor(expectedRtcBytes * 0.85);
        const maxRtcBytes = Math.ceil(expectedRtcBytes * 1.25);
        await expect
            .poll(async () => (await inspectDb(serviceWorker)).todayUsage[origin] ?? 0, {
                timeout: 10_000,
                message: `todayUsage[${origin}] >= ${expectedAfterWorker + minRtcBytes} after WebRTC`,
            })
            .toBeGreaterThanOrEqual(expectedAfterWorker + minRtcBytes);

        await delay(USAGE_FLUSH_SETTLE_MS);
        const dbAfter = await inspectDb(serviceWorker);
        const rtcDelta = (dbAfter.todayUsage[origin] ?? 0) - expectedAfterWorker;
        expect(rtcDelta).toBeGreaterThanOrEqual(minRtcBytes);
        expect(rtcDelta).toBeLessThanOrEqual(maxRtcBytes);

        await expect
            .poll(async () => (await getBadgeText()).length, {
                timeout: 4_000,
                message: "non-empty toolbar badge text after realtime-call",
            })
            .toBeGreaterThan(0);
    });

    test("youtube-vod", async ({
        mainPage,
        fixtureTarget,
        navigateMainPage,
        withToolbarPopup,
        assertPopupSettles,
    }) => {
        await navigateMainPage(fixtureTarget("fixture:youtube-vod"));

        // Upshift from default 1080p (154 MB/hour <= 500) to 2160p (1.31 GB/hour > 500) to trigger toaster.
        await mainPage.getByRole("button", { name: "Set video 2160p" }).click();
        const toastHost = mainPage.locator("#TubeSize-Toast-Host");
        await expect(toastHost).toBeVisible();
        await expect(toastHost.locator(".container")).toContainText(/\b2160p\b/);
        await expect(toastHost.locator(".container")).toContainText(/\b500\b/);

        await toastHost.getByRole("button", { name: "OK", exact: true }).click();
        await expect(toastHost).toBeHidden();

        await mainPage.getByRole("button", { name: "Open Quality Menu" }).click();
        await expect(
            mainPage.locator(".ytp-quality-menu .tubesize-quality-menu-panel").first(),
        ).toBeVisible();

        const menuAudit = await mainPage.evaluate((): QualityMenuAudit => {
            const badges: Record<string, string | null> = {};
            let premiumHasBadge = false;
            let autoHasBadge = false;

            for (const label of document.querySelectorAll(
                ".ytp-quality-menu .ytp-menuitem-label",
            )) {
                const span = label.querySelector("div > span");
                const badge = label.querySelector(".tubesize-quality-menu-panel");
                const badgeText = badge?.textContent?.trim() ?? null;
                if (!span) continue;

                if (span.querySelector(".ytp-premium-label")) {
                    premiumHasBadge = badge !== null;
                    continue;
                }

                const text = span.textContent?.trim() ?? "";
                if (text === "Auto") {
                    autoHasBadge = badge !== null;
                    continue;
                }

                badges[text] = badgeText;
            }

            return { badges, premiumHasBadge, autoHasBadge };
        });

        for (const resolution of ["2160p", "1080p", "720p"]) {
            expect(menuAudit.badges[resolution]).toMatch(/\b(?:KB|MB|GB)\b/);
        }
        expect(menuAudit.premiumHasBadge).toBe(false);
        expect(menuAudit.autoHasBadge).toBe(false);

        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requiredPatterns: [
                    { label: "1080p resolution", pattern: /\b1080p\b/ },
                    { label: "SI size unit (MB/GB)", pattern: /\b(?:MB|GB)\b/ },
                ],
            });
        });
    });

    test("youtube-hover-preview", async ({
        mainPage,
        serviceWorker,
        fixtureTarget,
        navigateMainPage,
    }) => {
        await clearMediaCacheKeys(serviceWorker);
        await serviceWorker.evaluate(async () => {
            await chrome.storage.sync.set({
                language: "en",
                hoverPreviewEnabled: true,
            });
        });

        try {
            await navigateMainPage(fixtureTarget("fixture:youtube-home"));

            const hoverHost = mainPage.locator("#TubeSize-Hover-Host");
            const vodThumb = mainPage.locator('[data-testid="card-vod-legacy"] #thumbnail');
            const vodTitle = mainPage.locator('[data-testid="card-vod-legacy"] #video-title-link');
            const liveThumb = mainPage.locator(
                '[data-testid="card-live-lockup"] .yt-lockup-view-model__content-image',
            );
            const membersThumb = mainPage.locator('[data-testid="card-members-only"] #thumbnail');
            const shortsThumb = mainPage.locator('[data-testid="card-shorts"] #thumbnail');
            const mixThumb = mainPage.locator('[data-testid="card-mix"] #thumbnail');
            const topFlipThumb = mainPage.locator('[data-testid="card-top-flip"] #thumbnail');
            const sidebarThumb = mainPage.locator('[data-testid="card-narrow-sidebar"] #thumbnail');

            // Quick hover (<800ms) must not show strip or populate cache.
            await vodThumb.hover();
            await delay(250);
            await mainPage.mouse.move(10, 10);
            await delay(650);
            await expect(hoverHost).toHaveCount(0);
            expect(await readMediaCacheKeys(serviceWorker)).not.toContain("youtube:I82j7AzMU80");

            // 800ms+ hover on uncached legacy VOD card shows 1080p/720p/480p/360p above thumbnail.
            await vodThumb.hover();
            await expect(hoverHost.locator(".tier").first()).toBeVisible();
            await expect(hoverHost.locator(".strip")).toHaveAttribute("data-placement", "above");
            await expect(hoverHost.locator(".tier-label")).toHaveText([
                "1080p",
                "720p",
                "480p",
                "360p",
            ]);

            // Simulated ytd-video-preview overlay must keep strip alive while pointer stays inside.
            await mainPage.evaluate(() => {
                const mount: unknown = Reflect.get(window, "__tsMountVideoPreview");
                if (typeof mount === "function") {
                    mount('[data-testid="card-vod-legacy"] #thumbnail');
                }
            });
            const vodBox = await vodThumb.boundingBox();
            expect(vodBox).not.toBeNull();
            await mainPage.mouse.move(
                vodBox!.x + vodBox!.width / 2,
                vodBox!.y + vodBox!.height / 2,
            );
            await delay(120);
            await expect(hoverHost).toHaveCount(1);
            await mainPage.evaluate(() => {
                const unmount: unknown = Reflect.get(window, "__tsUnmountVideoPreview");
                if (typeof unmount === "function") {
                    unmount();
                }
            });

            // Escape dismisses strip immediately.
            await mainPage.keyboard.press("Escape");
            await expect(hoverHost).toHaveCount(0);

            // Title hover on cached VOD anchors above thumbnail.
            await vodTitle.hover();
            await expect(hoverHost.locator(".tier").first()).toBeVisible();
            await mainPage.mouse.move(10, 10);
            await expect(hoverHost).toHaveCount(0);

            // Live lockup card shows live dot and /hour rates.
            await liveThumb.hover();
            await expect(hoverHost.locator(".live-dot")).toBeVisible();
            await expect(hoverHost.locator(".strip")).toContainText(/\/hour\b/);
            await mainPage.mouse.move(10, 10);
            await expect(hoverHost).toHaveCount(0);

            // Members-only card shows muted restriction note.
            await membersThumb.hover();
            await expect(hoverHost.locator(".note")).toContainText(/Members-only/i);
            await mainPage.mouse.move(10, 10);
            await expect(hoverHost).toHaveCount(0);

            // Shorts and Mix (list=) cards must never show the strip.
            await shortsThumb.hover();
            await delay(950);
            await expect(hoverHost).toHaveCount(0);

            await mixThumb.hover();
            await delay(950);
            await expect(hoverHost).toHaveCount(0);

            // Top-edge card flips below header; narrow sidebar card clamps inside right edge.
            await topFlipThumb.hover();
            await expect(hoverHost.locator(".tier").first()).toBeVisible();
            await expect(hoverHost.locator(".strip")).toHaveAttribute("data-placement", "below");

            await sidebarThumb.hover();
            await expect(hoverHost.locator(".tier").first()).toBeVisible();
            const clampedOk = await mainPage.evaluate(() => {
                const host = document.querySelector<HTMLElement>("#TubeSize-Hover-Host");
                const rect = host?.shadowRoot?.querySelector(".strip")?.getBoundingClientRect();
                return rect
                    ? rect.left >= 8 && rect.right <= document.documentElement.clientWidth - 7
                    : false;
            });
            expect(clampedOk, "Narrow sidebar hover strip overflowed viewport bounds.").toBe(true);

            // Turning hoverPreviewEnabled off blocks subsequent hovers without reload.
            await mainPage.mouse.move(10, 10);
            await expect(hoverHost).toHaveCount(0);
            await serviceWorker.evaluate(async () => {
                await chrome.storage.sync.set({ hoverPreviewEnabled: false });
            });
            await sidebarThumb.hover();
            await delay(950);
            await expect(hoverHost).toHaveCount(0);
        } finally {
            await serviceWorker.evaluate(async () => {
                await chrome.storage.sync.set({ hoverPreviewEnabled: true });
            });
        }
    });

    test("twitch-and-kick-live", async ({
        fixtureTarget,
        navigateMainPage,
        withToolbarPopup,
        assertPopupSettles,
    }) => {
        const expectedResolutions = ["1080p", "720p", "480p"] as const;
        const assertLivePopupRates = async (
            platform: string,
            popupPage: Parameters<Parameters<typeof withToolbarPopup>[0]>[0],
        ) => {
            await assertPopupSettles({
                popupPage,
                requiredPatterns: [
                    { label: "hourly SI rate", pattern: /\b(?:KB|MB|GB)\/hour\b/ },
                    { label: "per-minute SI rate", pattern: /\b(?:KB|MB|GB)\/min\b/ },
                ],
            });

            const rows = (await popupPage.locator('#root div[dir="ltr"]').allInnerTexts()).map(
                (text) => text.replaceAll(/\s+/g, " ").trim(),
            );

            for (const res of expectedResolutions) {
                const rowPattern = new RegExp(`\\b${res}\\b`);
                const row = rows.find((text) => rowPattern.test(text));
                expect(row, `${platform} live popup missing ${res} format row`).toBeDefined();
                expect(row).toMatch(/\b(?:KB|MB|GB)\/hour\b/);
                expect(row).toMatch(/\b(?:KB|MB|GB)\/min\b/);
            }
        };

        await navigateMainPage(fixtureTarget("fixture:twitch-live"));
        await withToolbarPopup(async (popupPage) => {
            await assertLivePopupRates("Twitch", popupPage);
        });

        await navigateMainPage(fixtureTarget("fixture:kick-live"));
        await withToolbarPopup(async (popupPage) => {
            await assertLivePopupRates("Kick", popupPage);
        });
    });

    test("twitch-client-id-cache", async ({
        mainPage,
        serviceWorker,
        fixtureTarget,
        navigateMainPage,
        withToolbarPopup,
        assertPopupSettles,
    }) => {
        await navigateMainPage(fixtureTarget("fixture:twitch-live"));

        await serviceWorker.evaluate(async () => {
            await chrome.storage.local.set({ twitchClientId: "stale-client-id" });
        });

        const clientIdFetches: string[] = [];
        const gqlClientIds: string[] = [];
        const onRequest = (request: {
            url: () => string;
            resourceType: () => string;
            headers: () => Record<string, string>;
        }) => {
            const url = request.url();
            if (url === "https://www.twitch.tv/hivise" && request.resourceType() === "fetch") {
                clientIdFetches.push(url);
            }
            if (url === "https://gql.twitch.tv/gql") {
                const clientId = request.headers()["client-id"];
                if (clientId) gqlClientIds.push(clientId);
            }
        };
        const context = mainPage.context();
        context.on("request", onRequest);

        try {
            await withToolbarPopup(async (popupPage) => {
                await assertPopupSettles({
                    popupPage,
                    requiredPatterns: [
                        { label: "hourly SI rate", pattern: /\b(?:KB|MB|GB)\/hour\b/ },
                    ],
                });
            });

            const storedId = await serviceWorker.evaluate(
                async () =>
                    (await chrome.storage.local.get("twitchClientId")).twitchClientId as
                        | string
                        | undefined,
            );
            expect(storedId).toBeDefined();
            expect(storedId).not.toBe("stale-client-id");
            expect(clientIdFetches).toHaveLength(1);
            expect(gqlClientIds[0]).toBe("stale-client-id");
            expect(gqlClientIds.slice(1)).not.toHaveLength(0);
            expect(gqlClientIds.slice(1).every((clientId) => clientId === storedId)).toBe(true);
        } finally {
            context.off("request", onRequest);
        }
    });

    test("twitch-and-kick-vod-titles", async ({
        serviceWorker,
        fixtureTarget,
        navigateMainPage,
        withToolbarPopup,
    }) => {
        await clearMediaCacheKeys(serviceWorker);
        await navigateMainPage(fixtureTarget("fixture:twitch-vod"));
        await withToolbarPopup(async (popupPage) => {
            const root = popupPage.locator("#root");
            await expect(root).toContainText("Ranked grind to Radiant");
            await expect(root).not.toContainText("Twitch Video");
        });

        await clearMediaCacheKeys(serviceWorker);
        await navigateMainPage(fixtureTarget("fixture:kick-vod-slug"));
        await withToolbarPopup(async (popupPage) => {
            await expect(popupPage.locator("#root")).toContainText("Ranked grind to Radiant");
        });

        await clearMediaCacheKeys(serviceWorker);
        await navigateMainPage(fixtureTarget("fixture:kick-vod"));
        await withToolbarPopup(async (popupPage) => {
            await expect(popupPage.locator("#root")).toContainText("Late night variety");
        });
    });

    test("embedded-and-generic-video", async ({
        mainPage,
        serviceWorker,
        fixtureTarget,
        navigateMainPage,
        withToolbarPopup,
        assertPopupSettles,
    }) => {
        // 5a. Embedded YouTube iframe on non-platform site + watchHistory attribution
        await navigateMainPage(fixtureTarget("fixture:embed-youtube"));
        await expect(mainPage.locator("#embed-status")).toContainText("Embed ready");

        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requiredPatterns: [
                    { label: "embedded YouTube title", pattern: /How does Claude Code/ },
                    { label: "1080p Current badge", pattern: /1080p[\s\S]*Current/ },
                    { label: "100.92 MB estimate", pattern: /100\.92 MB/ },
                ],
            });
        });

        await mainPage.getByRole("button", { name: "Trigger embed traffic 100 KB" }).click();
        await expect(mainPage.locator("#embed-status")).toContainText("Embed traffic 100000 done");
        await expect
            .poll(
                async () => {
                    const db = await inspectDb(serviceWorker);
                    return (
                        (db.todayUsage["https://video-blog.mock.invalid"] ?? 0) >= 100_000 &&
                        (db.todayWatchHistory["youtube:I82j7AzMU80"] ?? 0) >= 100_000
                    );
                },
                {
                    timeout: 8_000,
                    message:
                        "embedded YouTube traffic attributed to video-blog.mock.invalid siteUsage and youtube:I82j7AzMU80 watchHistory",
                },
            )
            .toBe(true);

        // 5b. Generic HLS MSE player (master + variant grouped via TabMediaRegistry)
        await navigateMainPage(fixtureTarget("fixture:generic-hls"));
        await expect(mainPage.locator("#hls-status")).toContainText("HLS manifests loaded");
        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requiredPatterns: [
                    { label: "HLS title", pattern: /Generic HLS Stream Demo/ },
                    { label: "1080p 300 MB", pattern: /1080p[\s\S]*300 MB/ },
                    { label: "720p 180 MB", pattern: /720p[\s\S]*180 MB/ },
                    { label: "480p 60 MB", pattern: /480p[\s\S]*60 MB/ },
                ],
            });
        });

        // 5c. Generic DASH MSE player inside Shadow DOM with separate Opus audio
        await navigateMainPage(fixtureTarget("fixture:generic-dash"));
        await expect(mainPage.locator("#dash-status")).toContainText("DASH manifest loaded");
        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requiredPatterns: [
                    { label: "DASH title", pattern: /Generic DASH Shadow Player/ },
                    { label: "1080p 312 MB (video + audio)", pattern: /1080p[\s\S]*312 MB/ },
                    { label: "720p 162 MB (video + audio)", pattern: /720p[\s\S]*162 MB/ },
                ],
            });
        });

        // 5d. Direct HTML5 <video> with HEAD Content-Length probe and fallback Video label
        await navigateMainPage(fixtureTarget("fixture:generic-direct"));
        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requireResolutionLabel: false,
                requiredPatterns: [
                    { label: "direct video title", pattern: /Direct MP4 Demo/ },
                    { label: "fallback Video label", pattern: /\bVideo\b/ },
                    { label: "45 MB probed size", pattern: /45 MB/ },
                ],
            });
        });

        // 5e. Multi-video switcher moves the playing clip to 1 / 2 while keeping page order for idle clips
        await navigateMainPage(fixtureTarget("fixture:multi-video"));
        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requireResolutionLabel: false,
                requiredPatterns: [
                    { label: "first clip title", pattern: /First Clip/ },
                    { label: "25 MB probed size", pattern: /25 MB/ },
                    { label: "switcher counter 1 / 2", pattern: /1 \/ 2/ },
                ],
            });
            await popupPage.getByRole("button", { name: "Next video" }).click();
            await assertPopupSettles({
                popupPage,
                requireResolutionLabel: false,
                requiredPatterns: [
                    { label: "second clip title", pattern: /Second Clip/ },
                    { label: "60 MB probed size", pattern: /60 MB/ },
                    { label: "switcher counter 2 / 2", pattern: /2 \/ 2/ },
                ],
            });
        });

        await mainPage.getByRole("button", { name: "Play Second Clip" }).click();
        await expect(mainPage.locator("#multi-status")).toContainText("Second Clip playing");
        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requiredPatterns: [
                    { label: "playing clip first", pattern: /Second Clip/ },
                    { label: "720p Current badge", pattern: /720p[\s\S]*Current/ },
                    { label: "60 MB probed size", pattern: /60 MB/ },
                    { label: "playing-first counter 1 / 2", pattern: /1 \/ 2/ },
                ],
            });
            await popupPage.getByRole("button", { name: "Next video" }).click();
            await assertPopupSettles({
                popupPage,
                requireResolutionLabel: false,
                requiredPatterns: [
                    { label: "idle first clip second", pattern: /First Clip/ },
                    { label: "25 MB probed size", pattern: /25 MB/ },
                    { label: "playing-first counter 2 / 2", pattern: /2 \/ 2/ },
                ],
            });
        });

        // 5f. Progressive MSE video+audio with off-screen preload filtered out and scrolled-away empty state
        await navigateMainPage(fixtureTarget("fixture:generic-progressive-mse"));
        await expect(mainPage.locator("#mse-status")).toContainText(
            "Progressive MSE tracks loaded",
        );
        await withToolbarPopup(async (popupPage) => {
            await assertPopupSettles({
                popupPage,
                requireResolutionLabel: false,
                requiredPatterns: [
                    { label: "progressive MSE title", pattern: /Progressive MSE Reel/ },
                    { label: "combined 32 MB size (28 MB video + 4 MB audio)", pattern: /32 MB/ },
                ],
            });
            await expect(
                popupPage.getByRole("navigation", { name: "Detected videos" }),
            ).toHaveCount(0);
        });

        await mainPage.evaluate(() => window.scrollTo(0, 1100));
        await withToolbarPopup(async (popupPage) => {
            await expect(popupPage.locator("[data-popup-state='offscreen-video']")).toBeVisible();
            await expect(popupPage.getByText("Scroll to a video")).toBeVisible();
        });

        // 5g. Unestimable DRM-protected video (EME MediaKeys attached, no readable manifest/tracks)
        await mainPage.evaluate(async () => {
            document.body.replaceChildren();
            window.scrollTo(0, 0);
            const video = document.createElement("video");
            video.style.width = "480px";
            video.style.height = "270px";
            document.body.append(video);
            const access = await navigator.requestMediaKeySystemAccess("org.w3.clearkey", [
                {
                    initDataTypes: ["cenc"],
                    videoCapabilities: [{ contentType: 'video/mp4; codecs="avc1.42E01E"' }],
                },
            ]);
            const keys = await access.createMediaKeys();
            await video.setMediaKeys(keys);
        });
        await withToolbarPopup(async (popupPage) => {
            await expect(popupPage.locator("[data-popup-state='protected-video']")).toBeVisible();
            await expect(popupPage.getByText("DRM-protected video")).toBeVisible();
        });
    });

    test("settings-and-rtl", async ({ mainPage, serviceWorker, extId, navigateMainPage }) => {
        lastTrackedSiteLeftAt = Date.now();
        try {
            await navigateMainPage(resolveTargetUrl(extId, "settings"));

            const downloadTrackingSwitch = mainPage.getByRole("switch", {
                name: "Track browser file downloads",
            });
            await expect(downloadTrackingSwitch).toBeVisible();
            await expect(downloadTrackingSwitch).toHaveAttribute("aria-checked", "false");

            const advancedSwitch = mainPage.getByRole("switch", {
                name: "Enable advanced view",
            });
            await expect(advancedSwitch).toBeVisible();
            await advancedSwitch.click();
            await expect(advancedSwitch).toHaveAttribute("aria-checked", "true");

            await mainPage.getByRole("combobox", { name: "Language" }).click();
            await mainPage.getByRole("option", { name: "العربية" }).click();
            await expect(mainPage.locator("html")).toHaveAttribute("dir", "rtl");
            await expect(mainPage.locator("html")).toHaveAttribute("lang", "ar");

            await mainPage.reload({ waitUntil: "domcontentloaded" });
            const settled = await waitForSettle(mainPage, 6_000);
            expect(settled, "Settings page did not settle after reload.").toBe(true);
            const summary = await readPageSummary(mainPage);
            expect(
                summary.hasErrorBoundary,
                "Settings page rendered an error boundary after reload.",
            ).toBe(false);

            await expect(mainPage.locator("html")).toHaveAttribute("dir", "rtl");
            await expect(mainPage.locator("html")).toHaveAttribute("lang", "ar");

            const arabicDownloadTrackingSwitch = mainPage.getByRole("switch", {
                name: "تتبّع تنزيلات ملفات المتصفح",
            });
            await expect(arabicDownloadTrackingSwitch).toBeVisible();
            await expect(arabicDownloadTrackingSwitch).toHaveAttribute("aria-checked", "false");

            const sync = await serviceWorker.evaluate(
                async () =>
                    (await chrome.storage.sync.get(null)) as {
                        advancedView?: unknown;
                        language?: unknown;
                    },
            );
            expect(sync).toMatchObject({ advancedView: true, language: "ar" });
        } finally {
            await serviceWorker.evaluate(async () => {
                await chrome.storage.sync.set({
                    language: "en",
                    advancedView: false,
                });
            });
        }
    });

    test("dashboard-lifecycle", async ({
        mainPage,
        serviceWorker,
        extId,
        profileDir,
        navigateMainPage,
        getBadgeText,
    }) => {
        // Wait for any buffered webRequest usage from earlier platform fixture pages (3s auto-flush)
        // to settle before seeding, so late background flushes cannot perturb exact byte assertions.
        if (lastTrackedSiteLeftAt > 0) {
            const remainingMs = USAGE_FLUSH_SETTLE_MS - (Date.now() - lastTrackedSiteLeftAt);
            if (remainingMs > 0) await delay(remainingMs);
        }

        await serviceWorker.evaluate(async () => {
            await chrome.storage.sync.set({ language: "en", advancedView: false });
        });
        const seeded = await applySeed(serviceWorker, "full");
        await navigateMainPage(resolveTargetUrl(extId, "daily"));

        const chartBar = mainPage.locator(".recharts-bar-rectangle").first();
        await expect(chartBar).toBeVisible();

        const [download] = await Promise.all([
            mainPage.waitForEvent("download", { timeout: 10_000 }),
            mainPage.getByRole("button", { name: "Export To JSON" }).click(),
        ]);
        const exportPath = join(profileDir, download.suggestedFilename() || "tubesize-export.json");
        await download.saveAs(exportPath);

        const parsed = JSON.parse(readFileSync(exportPath, "utf8")) as unknown;
        expect(Array.isArray(parsed)).toBe(true);
        expect(parsed).toHaveLength(14);
        for (const entry of parsed as ExportedUsageDay[]) {
            expect(typeof entry?.day).toBe("string");
            expect(entry.usage).toEqual(expect.any(Object));
        }

        await mainPage.getByRole("button", { name: "Clear All Usage Data" }).click();
        await mainPage.getByRole("button", { name: "Continue" }).click();
        await expect(mainPage.getByText("No usage data available.")).toBeVisible();

        await expect
            .poll(async () => (await inspectDb(serviceWorker)).siteUsageDays, {
                timeout: 6_000,
                message: "siteUsageDays === 0 after Clear All",
            })
            .toBe(0);
        await expect
            .poll(getBadgeText, { timeout: 4_000, message: 'badge text === "" after Clear All' })
            .toBe("");

        const [chooser] = await Promise.all([
            mainPage.waitForEvent("filechooser", { timeout: 10_000 }),
            mainPage.getByRole("button", { name: "Import JSON" }).click(),
        ]);
        await chooser.setFiles(exportPath);

        await expect(chartBar).toBeVisible();

        await expect
            .poll(
                async () => {
                    const db = await inspectDb(serviceWorker);
                    return { siteUsageDays: db.siteUsageDays, totalBytes: db.totalBytes };
                },
                {
                    timeout: 6_000,
                    message: `siteUsageDays === 14 && totalBytes === ${seeded.totalBytes} after Import JSON`,
                },
            )
            .toEqual({ siteUsageDays: 14, totalBytes: seeded.totalBytes });

        await expect
            .poll(async () => (await getBadgeText()).length, {
                timeout: 4_000,
                message: "non-empty badge text after Import JSON",
            })
            .toBeGreaterThan(0);

        const summary = await readPageSummary(mainPage);
        expect(
            summary.hasErrorBoundary,
            "Dashboard rendered an error boundary after Import JSON.",
        ).toBe(false);
    });
});
