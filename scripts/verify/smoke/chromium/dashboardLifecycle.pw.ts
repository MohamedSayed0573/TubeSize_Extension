import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readPageSummary, resolveTargetUrl } from "../../browser";
import { inspectDb } from "../../seed";
import { expect, test } from "../helpers/chromiumFixtures";

interface ExportedUsageDay {
    day?: unknown;
    usage?: unknown;
}

test("dashboard-lifecycle", async ({
    mainPage,
    serviceWorker,
    extId,
    profileDir,
    navigateMainPage,
    getBadgeText,
    resetUsage,
}) => {
    await serviceWorker.evaluate(async () => {
        await chrome.storage.sync.set({ language: "en", advancedView: false });
    });
    const seeded = await resetUsage("full");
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
    await expect(mainPage.getByText("Your data will show up here as you browse")).toBeVisible();

    await expect
        .poll(async () => (await inspectDb(serviceWorker)).siteUsageDays, {
            timeout: 6_000,
            message: "siteUsageDays === 0 after Clear All",
        })
        .toBe(0);
    await expect
        .poll(getBadgeText, {
            timeout: 4_000,
            message: 'badge text === "" after Clear All',
        })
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
                return {
                    siteUsageDays: db.siteUsageDays,
                    totalBytes: db.totalBytes,
                    todayUploads: db.todayUploads,
                };
            },
            {
                timeout: 6_000,
                message: `14 days, ${seeded.totalBytes} bytes and today's uploads after Import JSON`,
            },
        )
        .toEqual({
            siteUsageDays: 14,
            totalBytes: seeded.totalBytes,
            todayUploads: seeded.todayUploads,
        });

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
