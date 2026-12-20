import { defineConfig } from "@playwright/test";

const fixturePort = Number(process.env.TUBESIZE_FIXTURE_PORT ?? 43123);

export default defineConfig({
    testDir: "./scripts/verify/smoke",
    testMatch: "**/*.pw.ts",
    fullyParallel: false,
    workers: 1,
    timeout: 60_000,
    expect: {
        timeout: 10_000,
    },
    outputDir: ".verify-evidence/test-results",
    reporter: process.env.CI ? [["list"], ["github"]] : [["list"]],
    use: {
        screenshot: "only-on-failure",
        trace: "retain-on-failure",
    },
    webServer: {
        command: "bun scripts/verify/fixtureServer.ts",
        url: `http://127.0.0.1:${fixturePort}/__fixture__/usage-site`,
        reuseExistingServer: !process.env.CI && !process.env.TUBESIZE_FIXTURE_PORT,
        env: {
            TUBESIZE_FIXTURE_PORT: String(fixturePort),
        },
    },
    projects: [
        {
            name: "chromium",
            testMatch: /chromium\.pw\.ts$/,
        },
        {
            name: "firefox",
            testMatch: /firefox\.pw\.ts$/,
        },
    ],
});
