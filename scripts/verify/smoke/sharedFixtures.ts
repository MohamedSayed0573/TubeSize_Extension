import { resolve } from "node:path";

import { test as base, expect } from "@playwright/test";

import type { RuntimeIssue } from "../browser";
import { readFixturePort } from "../fixturePort";
import { type FixtureTarget, resolveFixtureTarget } from "../fixtures";

/** Fixtures both browser suites share; each suite extends this with its own session. */
export const smokeTest = base.extend<
    {
        fixtureTarget: (target: FixtureTarget) => {
            url: string;
            viewport: { width: number; height: number };
        };
    },
    { fixturePort: number }
>({
    fixturePort: [
        async ({}, use) => {
            await use(readFixturePort());
        },
        { scope: "worker" },
    ],
    fixtureTarget: async ({ fixturePort }, use) => {
        await use((target) => resolveFixtureTarget(target, fixturePort));
    },
});

/** Built extension directory, overridable by `envVar` (set by `verify smoke`). */
export function resolveExtDir(envVar: string, outputDir: "chrome-mv3" | "firefox-mv3"): string {
    return (
        process.env[envVar] ?? resolve(import.meta.dirname, "..", "..", "..", ".output", outputDir)
    );
}

export function readLaunchTimeoutMs(): number {
    return Number(process.env.TUBESIZE_LAUNCH_TIMEOUT_MS ?? 30_000);
}

/**
 * Runs `prepare` on a launched session, then hands it to `use`, asserting no runtime issues
 * at startup or at teardown, and always closing it.
 */
export async function useSessionWithIssueChecks<
    S extends { issues: RuntimeIssue[]; close(): Promise<void> },
>(
    session: S,
    browserLabel: string,
    prepare: (session: S) => Promise<void>,
    use: (session: S) => Promise<void>,
): Promise<void> {
    try {
        await prepare(session);
        expect(
            session.issues,
            `Unexpected ${browserLabel} extension startup runtime issue(s)`,
        ).toEqual([]);
        await use(session);
        expect(
            session.issues,
            `Unexpected trailing ${browserLabel} extension runtime issue(s)`,
        ).toEqual([]);
    } finally {
        await session.close();
    }
}

/** Asserts no runtime issues were logged during the test, then clears them for the next test. */
export function expectNoNewIssues(issues: RuntimeIssue[], browserLabel: string): void {
    expect(issues.splice(0), `Unexpected ${browserLabel} extension runtime issue(s)`).toEqual([]);
}

export { expect };
