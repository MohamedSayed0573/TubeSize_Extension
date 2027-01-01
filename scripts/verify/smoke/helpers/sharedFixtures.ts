import { resolve } from "node:path";

import { test as base, expect, type Page } from "@playwright/test";

import type { RuntimeIssue } from "../../browser";
import { readFixturePort } from "../../fixturePort";
import {
    type FixtureTarget,
    REALTIME_MODULE_WORKER_EXPECTED_BYTES,
    REALTIME_MODULE_WORKER_SENT_BYTES,
    REALTIME_WS_EXPECTED_BYTES,
    REALTIME_WS_SENT_BYTES,
    resolveFixtureTarget,
} from "../../fixtures";
import type { Traffic } from "../../seed";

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

/** What `fixture:usage-site` transfers when its "Run all usage paths" button is clicked. */
export const USAGE_SITE_DOWNLOADS: Traffic = { downloaded: 570_000, uploaded: 0 };

export const REALTIME_WS_TRAFFIC: Traffic = {
    downloaded: REALTIME_WS_EXPECTED_BYTES - REALTIME_WS_SENT_BYTES,
    uploaded: REALTIME_WS_SENT_BYTES,
};

export const REALTIME_WS_AND_WORKER_TRAFFIC: Traffic = {
    downloaded:
        REALTIME_WS_TRAFFIC.downloaded +
        REALTIME_MODULE_WORKER_EXPECTED_BYTES -
        REALTIME_MODULE_WORKER_SENT_BYTES,
    uploaded: REALTIME_WS_TRAFFIC.uploaded + REALTIME_MODULE_WORKER_SENT_BYTES,
};

/**
 * Runs every upload path of the open `fixture:usage-site` page. Then waits until the uploaded side
 * has grown by exactly the bytes the server received, and the downloaded side hasn't changed.
 */
export async function expectOnlyUploadsAdded(
    page: Page,
    readToday: () => Promise<Traffic>,
): Promise<void> {
    const uploadedBytesUrl = new URL("uploaded-bytes", page.url()).href;
    const readServerBytes = async (): Promise<number> => {
        const response = await page.request.get(uploadedBytesUrl);
        return await response.json();
    };
    const serverBefore = await readServerBytes();
    const before = await readToday();

    await page.locator("#btn-uploads").click();
    await expect(page.locator("#usage-status")).toContainText("Uploads done");
    await page.locator('#upload-form input[type="file"]').setInputFiles({
        name: "holiday.zip",
        mimeType: "application/zip",
        buffer: Buffer.alloc(300_000),
    });
    await page.locator('#upload-form button[type="submit"]').click();
    await page.waitForURL("**/upload-form");

    expect(await readServerBytes()).toBeGreaterThan(serverBefore + 450_000);
    // Read both each time: the beacon the page sends as it closes arrives last.
    await expect
        .poll(
            async () => {
                const { downloaded, uploaded } = await readToday();
                const received = (await readServerBytes()) - serverBefore;
                return {
                    extraDownloaded: downloaded - before.downloaded,
                    uploadedMinusReceived: uploaded - before.uploaded - received,
                };
            },
            { timeout: 8_000, message: "only the uploaded side grew, by what the server received" },
        )
        .toEqual({ extraDownloaded: 0, uploadedMinusReceived: 0 });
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
