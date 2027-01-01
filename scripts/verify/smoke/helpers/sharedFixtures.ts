import { resolve } from "node:path";

import { test as base, expect, type Page } from "@playwright/test";

import type { RuntimeIssue } from "../../browser";
import { readFixturePort } from "../../fixturePort";
import { type FixtureTarget, resolveFixtureTarget } from "../../fixtures";
import type { DbSnapshot } from "../../seed";

export const USAGE_SITE_EXPECTED_BYTES = 570_000;
export const USAGE_FLUSH_SETTLE_MS = 3_500;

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

/**
 * Runs every upload path of `fixture:usage-site`, then waits until the usage TubeSize counted, and
 * the part of it that it counted as uploads, both equal the bytes the server received.
 */
export async function expectUploadsCounted(
    page: Page,
    url: string,
    readToday: () => Promise<Pick<DbSnapshot, "todayUsage" | "todayUploads">>,
): Promise<void> {
    const readUploadedBytes = async (): Promise<number> => {
        const response = await page.request.get(new URL("uploaded-bytes", url).href);
        return await response.json();
    };
    const before = await readUploadedBytes();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.locator("#btn-uploads").click();
    await expect(page.locator("#usage-status")).toContainText("Uploads done");
    await page.locator('#upload-form input[type="file"]').setInputFiles({
        name: "holiday.zip",
        mimeType: "application/zip",
        buffer: Buffer.alloc(300_000),
    });
    await page.locator('#upload-form button[type="submit"]').click();
    await page.waitForURL("**/upload-form");

    expect(await readUploadedBytes()).toBeGreaterThan(before + 450_000);
    // Read both each time: the beacon the page sends as it closes arrives last.
    await expect
        .poll(
            async () => {
                const { todayUsage, todayUploads } = await readToday();
                const received = (await readUploadedBytes()) - before;
                const { origin } = new URL(url);
                return [todayUsage, todayUploads].map((bytes) => (bytes[origin] ?? 0) - received);
            },
            {
                timeout: 8_000,
                message: "Counted total and uploads, minus the bytes the server received",
            },
        )
        .toEqual([0, 0]);
}

export function resolveExtDir(envVar: string, outputDir: "chrome-mv3" | "firefox-mv3"): string {
    return (
        process.env[envVar] ??
        resolve(import.meta.dirname, "..", "..", "..", "..", ".output", outputDir)
    );
}

export function readLaunchTimeoutMs(): number {
    return Number(process.env.TUBESIZE_LAUNCH_TIMEOUT_MS ?? 30_000);
}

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

export function expectNoNewIssues(issues: RuntimeIssue[], browserLabel: string): void {
    expect(issues.splice(0), `Unexpected ${browserLabel} extension runtime issue(s)`).toEqual([]);
}

export { expect };
