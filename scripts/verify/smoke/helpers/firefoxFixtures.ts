import { setTimeout as delay } from "node:timers/promises";

import type { Page } from "@playwright/test";

import {
    clearFirefoxDbAndBadge,
    type FirefoxExtensionSession,
    launchFirefoxExtension,
} from "../../firefox/browser";
import { installPlatformRoutes } from "../../fixtures";
import {
    expect,
    expectNoNewIssues,
    readLaunchTimeoutMs,
    resolveExtDir,
    smokeTest,
    USAGE_FLUSH_SETTLE_MS,
    useSessionWithIssueChecks,
} from "./sharedFixtures";

export interface FirefoxWorkerFixtures {
    firefoxSession: FirefoxExtensionSession;
}

export interface FirefoxTestFixtures {
    mainPage: Page;
    /** Waits out usage writes from the previous test's page, then clears the database and badge. */
    resetUsage: () => Promise<void>;
    verifyNoRuntimeIssues: void;
}

export const test = smokeTest.extend<FirefoxTestFixtures, FirefoxWorkerFixtures>({
    firefoxSession: [
        async ({}, use, workerInfo) => {
            const extDir = resolveExtDir("TUBESIZE_FIREFOX_EXT_DIR", "firefox-mv3");
            const session = await launchFirefoxExtension(workerInfo, extDir, readLaunchTimeoutMs());
            await useSessionWithIssueChecks(
                session,
                "Firefox",
                async (s) => {
                    await installPlatformRoutes(s.context);
                },
                use,
            );
        },
        { scope: "worker" },
    ],

    mainPage: async ({ firefoxSession }, use) => {
        await use(firefoxSession.page);
    },

    resetUsage: async ({ firefoxSession, mainPage }, use) => {
        await use(async () => {
            await mainPage.goto("about:blank");
            await delay(USAGE_FLUSH_SETTLE_MS);
            await clearFirefoxDbAndBadge(firefoxSession);
        });
    },

    verifyNoRuntimeIssues: [
        async ({ firefoxSession }, use) => {
            await use();
            expectNoNewIssues(firefoxSession.issues, "Firefox");
        },
        { auto: true },
    ],
});

export { expect };
