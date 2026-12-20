import { resolve } from "node:path";

import { test as base, expect, type Page } from "@playwright/test";

import { type FirefoxExtensionSession, launchFirefoxExtension } from "../firefox/browser";
import { type FixtureTarget, installPlatformRoutes, resolveFixtureTarget } from "../fixtures";

const DEFAULT_FIREFOX_EXT_DIR = resolve(
    import.meta.dirname,
    "..",
    "..",
    "..",
    ".output",
    "firefox-mv3",
);

export interface FirefoxWorkerFixtures {
    firefoxSession: FirefoxExtensionSession;
    fixturePort: number;
}

export interface FirefoxTestFixtures {
    page: Page;
    fixtureTarget: (target: FixtureTarget) => {
        url: string;
        viewport: { width: number; height: number };
    };
    verifyNoRuntimeIssues: void;
}

export const test = base.extend<FirefoxTestFixtures, FirefoxWorkerFixtures>({
    fixturePort: [
        async ({}, use) => {
            await use(Number(process.env.TUBESIZE_FIXTURE_PORT ?? 43123));
        },
        { scope: "worker" },
    ],

    firefoxSession: [
        async ({}, use, workerInfo) => {
            const extDir = process.env.TUBESIZE_FIREFOX_EXT_DIR ?? DEFAULT_FIREFOX_EXT_DIR;
            const timeoutMs = Number(process.env.TUBESIZE_LAUNCH_TIMEOUT_MS ?? 30_000);
            const session = await launchFirefoxExtension(workerInfo, extDir, timeoutMs);
            try {
                await installPlatformRoutes(session.context);
                expect(
                    session.issues,
                    "Unexpected Firefox extension startup runtime issue(s)",
                ).toEqual([]);
                await use(session);
                expect(
                    session.issues,
                    "Unexpected trailing Firefox extension runtime issue(s)",
                ).toEqual([]);
            } finally {
                await session.close();
            }
        },
        { scope: "worker" },
    ],

    page: async ({ firefoxSession }, use) => {
        await use(firefoxSession.page);
    },

    fixtureTarget: async ({ fixturePort }, use) => {
        await use((target) => resolveFixtureTarget(target, fixturePort));
    },

    verifyNoRuntimeIssues: [
        async ({ firefoxSession }, use) => {
            await use();
            const stepIssues = firefoxSession.issues.splice(0);
            expect(stepIssues, "Unexpected Firefox extension runtime issue(s)").toEqual([]);
        },
        { auto: true },
    ],
});

export { expect };
