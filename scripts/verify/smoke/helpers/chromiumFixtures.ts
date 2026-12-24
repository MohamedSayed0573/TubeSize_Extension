import { setTimeout as delay } from "node:timers/promises";

import type { Page, Worker } from "@playwright/test";

import {
    type ChromiumExtensionSession,
    createToolbarPopupController,
    launchExtension,
    readPageSummary,
    waitForSettle,
} from "../../browser";
import { installPlatformRoutes } from "../../fixtures";
import { applySeed, type DbSnapshot, type SeedMode } from "../../seed";
import {
    expect,
    expectNoNewIssues,
    readLaunchTimeoutMs,
    resolveExtDir,
    smokeTest,
    USAGE_FLUSH_SETTLE_MS,
    useSessionWithIssueChecks,
} from "./sharedFixtures";

export interface ChromiumWorkerFixtures {
    extensionSession: ChromiumExtensionSession;
}

export interface ChromiumTestFixtures {
    mainPage: Page;
    serviceWorker: Worker;
    extId: string;
    profileDir: string;
    getBadgeText: () => Promise<string>;
    /** Waits out usage writes from the previous test's page, then seeds the database. */
    resetUsage: (seed: SeedMode) => Promise<DbSnapshot>;
    navigateMainPage: (target: {
        url: string;
        viewport?: { width: number; height: number };
    }) => Promise<void>;
    withToolbarPopup: <T>(fn: (popupPage: Page) => Promise<T>) => Promise<T>;
    assertPopupSettles: (opts: {
        popupPage: Page;
        requiredPatterns: readonly { label: string; pattern: RegExp }[];
        requireResolutionLabel?: boolean;
    }) => Promise<string>;
    verifyNoRuntimeIssues: void;
}

export const test = smokeTest.extend<ChromiumTestFixtures, ChromiumWorkerFixtures>({
    extensionSession: [
        async ({}, use, workerInfo) => {
            const extDir = resolveExtDir("TUBESIZE_CHROME_EXT_DIR", "chrome-mv3");
            const session = await launchExtension(workerInfo, extDir, readLaunchTimeoutMs(), {
                enableCdp: true,
            });
            await useSessionWithIssueChecks(
                session,
                "Chromium",
                async (s) => {
                    if (!s.cdpPort) {
                        throw new Error("CDP port was not assigned for Chromium smoke session.");
                    }
                    await installPlatformRoutes(s.context);
                },
                use,
            );
        },
        { scope: "worker" },
    ],

    mainPage: async ({ extensionSession }, use) => {
        await use(extensionSession.page);
    },

    serviceWorker: async ({ extensionSession }, use) => {
        await use(extensionSession.serviceWorker);
    },

    extId: async ({ extensionSession }, use) => {
        await use(extensionSession.extId);
    },

    profileDir: async ({ extensionSession }, use) => {
        await use(extensionSession.profileDir);
    },

    getBadgeText: async ({ serviceWorker }, use) => {
        await use(
            async () =>
                await serviceWorker.evaluate(async () => await chrome.action.getBadgeText({})),
        );
    },

    resetUsage: async ({ mainPage, serviceWorker }, use) => {
        await use(async (seed) => {
            await mainPage.goto("about:blank");
            await delay(USAGE_FLUSH_SETTLE_MS);
            await serviceWorker.evaluate(async () => {
                await chrome.action.setBadgeText({ text: "" });
            });
            return await applySeed(serviceWorker, seed);
        });
    },

    navigateMainPage: async ({ mainPage }, use) => {
        await use(async (target) => {
            if (target.viewport) await mainPage.setViewportSize(target.viewport);
            await mainPage.goto(target.url, { waitUntil: "domcontentloaded" });
            const ready = await waitForSettle(mainPage, 6_000);
            expect(ready, `Page did not settle after navigating to ${target.url}`).toBe(true);
            const summary = await readPageSummary(mainPage);
            expect(summary.hasErrorBoundary, `Error boundary rendered on ${target.url}`).toBe(
                false,
            );
        });
    },

    withToolbarPopup: async ({ extensionSession }, use) => {
        const popupController = createToolbarPopupController({
            getMainPage: () => extensionSession.page,
            serviceWorker: extensionSession.serviceWorker,
            cdpPort: extensionSession.cdpPort!,
            extId: extensionSession.extId,
            issues: extensionSession.issues,
            defaultTimeoutMs: 6_000,
        });

        try {
            await use(async (fn) => await popupController.withPopup((popupPage) => fn(popupPage)));
        } finally {
            await popupController.close();
        }
    },

    assertPopupSettles: async ({}, use) => {
        await use(async ({ popupPage, requiredPatterns, requireResolutionLabel = true }) => {
            const root = popupPage.locator("#root");
            await expect(root).toBeVisible();
            await expect(
                root.locator('[data-slot="skeleton"], .animate-spin, [role="progressbar"]'),
            ).toHaveCount(0);
            await expect(root).not.toHaveText(/^\s*$/);
            if (requireResolutionLabel) {
                await expect(root).toContainText(/\b\d+p\b/, { useInnerText: true });
                await expect(root).toContainText(/\b(?:B|KB|MB|GB)\b/, {
                    useInnerText: true,
                });
            }

            const summary = await readPageSummary(popupPage);
            expect(summary.hasErrorBoundary, "Popup rendered an error boundary.").toBe(false);

            for (const { label, pattern } of requiredPatterns) {
                await expect(root, `Popup missing expected ${label}`).toContainText(pattern, {
                    useInnerText: true,
                });
            }

            return (await root.innerText()).trim();
        });
    },

    verifyNoRuntimeIssues: [
        async ({ extensionSession }, use) => {
            await use();
            expectNoNewIssues(extensionSession.issues, "Chromium");
        },
        { auto: true },
    ],
});

export { expect };
