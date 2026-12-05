import { resolve } from "node:path";

import { test as base, expect, type Page, type Worker } from "@playwright/test";

import {
    type ChromiumExtensionSession,
    launchExtension,
    openToolbarPopup,
    readPageSummary,
    waitForSettle,
} from "../browser";
import { type FixtureTarget, installPlatformRoutes, resolveFixtureTarget } from "../fixtures";

const DEFAULT_CHROME_EXT_DIR = resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    ".output",
    "chrome-mv3",
);

export interface ChromiumWorkerFixtures {
    extensionSession: ChromiumExtensionSession;
    fixturePort: number;
}

export interface ChromiumTestFixtures {
    mainPage: Page;
    serviceWorker: Worker;
    extId: string;
    profileDir: string;
    fixtureTarget: (target: FixtureTarget) => {
        url: string;
        viewport: { width: number; height: number };
    };
    getBadgeText: () => Promise<string>;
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

export const test = base.extend<ChromiumTestFixtures, ChromiumWorkerFixtures>({
    fixturePort: [
        async ({}, use) => {
            await use(Number(process.env.TUBESIZE_FIXTURE_PORT ?? 43123));
        },
        { scope: "worker" },
    ],

    extensionSession: [
        async ({}, use, workerInfo) => {
            const extDir = process.env.TUBESIZE_CHROME_EXT_DIR ?? DEFAULT_CHROME_EXT_DIR;
            const timeoutMs = Number(process.env.TUBESIZE_LAUNCH_TIMEOUT_MS ?? 30_000);
            const session = await launchExtension(workerInfo, extDir, timeoutMs, {
                enableCdp: true,
            });
            try {
                if (!session.cdpPort) {
                    throw new Error("CDP port was not assigned for Chromium smoke session.");
                }
                await installPlatformRoutes(session.context);
                expect(
                    session.issues,
                    "Unexpected Chromium extension startup runtime issue(s)",
                ).toEqual([]);
                await use(session);
                expect(
                    session.issues,
                    "Unexpected trailing Chromium extension runtime issue(s)",
                ).toEqual([]);
            } finally {
                await session.close();
            }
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

    fixtureTarget: async ({ fixturePort }, use) => {
        await use((target) => resolveFixtureTarget(target, fixturePort));
    },

    getBadgeText: async ({ serviceWorker }, use) => {
        await use(
            async () =>
                await serviceWorker.evaluate(async () => await chrome.action.getBadgeText({})),
        );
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
        let closePopup: (() => Promise<void>) | null = null;
        const closeActive = async () => {
            if (!closePopup) return;
            const fn = closePopup;
            closePopup = null;
            await fn();
        };

        try {
            await use(async (fn) => {
                await closeActive();
                const opened = await openToolbarPopup({
                    mainPage: extensionSession.page,
                    serviceWorker: extensionSession.serviceWorker,
                    cdpPort: extensionSession.cdpPort!,
                    extId: extensionSession.extId,
                    issues: extensionSession.issues,
                    timeoutMs: 6_000,
                });
                closePopup = opened.close;
                try {
                    return await fn(opened.popupPage);
                } finally {
                    await closeActive();
                }
            });
        } finally {
            await closeActive();
        }
    },

    assertPopupSettles: async ({}, use) => {
        await use(async ({ popupPage, requiredPatterns, requireResolutionLabel = true }) => {
            const root = popupPage.locator("#root");
            await expect(root).toBeVisible();
            await expect(root.locator('[data-slot="skeleton"], .animate-spin')).toHaveCount(0);
            await expect(root).not.toHaveText(/^\s*$/);
            if (requireResolutionLabel) {
                await expect(root).toContainText(/\b\d+p\b/, { useInnerText: true });
                await expect(root).toContainText(/\b(?:B|KB|MB|GB)\b/, { useInnerText: true });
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
            const stepIssues = extensionSession.issues.splice(0);
            expect(stepIssues, "Unexpected extension runtime issue(s)").toEqual([]);
        },
        { auto: true },
    ],
});

export { expect };
