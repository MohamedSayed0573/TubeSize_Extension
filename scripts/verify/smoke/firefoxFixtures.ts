import type { Page } from "@playwright/test";

import { type FirefoxExtensionSession, launchFirefoxExtension } from "../firefox/browser";
import { installPlatformRoutes } from "../fixtures";
import {
    expect,
    expectNoNewIssues,
    readLaunchTimeoutMs,
    resolveExtDir,
    smokeTest,
    useSessionWithIssueChecks,
} from "./sharedFixtures";

export interface FirefoxWorkerFixtures {
    firefoxSession: FirefoxExtensionSession;
}

export interface FirefoxTestFixtures {
    mainPage: Page;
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

    verifyNoRuntimeIssues: [
        async ({ firefoxSession }, use) => {
            await use();
            expectNoNewIssues(firefoxSession.issues, "Firefox");
        },
        { auto: true },
    ],
});

export { expect };
