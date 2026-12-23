import { describe, expect, test } from "bun:test";

import { shouldRecordPageIssue } from "../../../scripts/verify/browser";
import { buildSmokePlaywrightArgs } from "../../../scripts/verify/cli/suitesCommand";
import { ScreenshotRequestSchema } from "../../../scripts/verify/protocol";

const EXT_ID = "opmfdldohcpplcapmldbacjmlidgakgl";

describe("shouldRecordPageIssue", () => {
    test("keeps errors from extension pages, local fixtures, mock domains, and active fixture routes", () => {
        expect(
            shouldRecordPageIssue({
                pageUrl: `chrome-extension://${EXT_ID}/popup.html#/`,
                extId: EXT_ID,
                message: "TypeError: boom",
            }),
        ).toBe(true);

        expect(
            shouldRecordPageIssue({
                pageUrl: "http://127.0.0.1:35661/__fixture__/usage-site",
                extId: EXT_ID,
                message: "ReferenceError: fixture bug",
            }),
        ).toBe(true);

        expect(
            shouldRecordPageIssue({
                pageUrl: "http://localhost:4123/__fixture__/realtime-call",
                extId: EXT_ID,
                message: "Error in local fixture",
            }),
        ).toBe(true);

        expect(
            shouldRecordPageIssue({
                pageUrl: "https://video-blog.mock.invalid/article-embed",
                extId: EXT_ID,
                message: "Mock page console error",
            }),
        ).toBe(true);

        expect(
            shouldRecordPageIssue({
                pageUrl: "https://www.youtube.com/watch?v=I82j7AzMU80",
                extId: EXT_ID,
                message: "Synthetic YouTube fixture error",
                isFixtureRouteActive: true,
            }),
        ).toBe(true);

        expect(
            shouldRecordPageIssue({
                pageUrl: "about:blank",
                extId: EXT_ID,
                message: "Unexpected blank page error",
            }),
        ).toBe(true);
    });

    test("keeps extension content-script errors on external pages via stack message or console locationUrl", () => {
        expect(
            shouldRecordPageIssue({
                pageUrl: "https://www.facebook.com/reel/1739329837765624",
                extId: EXT_ID,
                message: `TypeError: bad read\n  at chrome-extension://${EXT_ID}/content-scripts/genericObserver.js:42:10`,
                isFixtureRouteActive: false,
            }),
        ).toBe(true);

        expect(
            shouldRecordPageIssue({
                pageUrl: "https://www.facebook.com/reel/1739329837765624",
                extId: EXT_ID,
                message: "Observer failed to patch fetch",
                locationUrl: `chrome-extension://${EXT_ID}/content-scripts/genericObserver.js`,
                isFixtureRouteActive: false,
            }),
        ).toBe(true);
    });

    test("drops unrelated third-party console and page errors on live external websites", () => {
        expect(
            shouldRecordPageIssue({
                pageUrl: "https://www.facebook.com/reel/1739329837765624",
                extId: EXT_ID,
                message: "ErrorUtils caught an error: StartStreamFailure UNAUTHENTICATED",
                locationUrl: "https://static.xx.fbcdn.net/rsrc.php/v4/foo.js",
                isFixtureRouteActive: false,
            }),
        ).toBe(false);

        expect(
            shouldRecordPageIssue({
                pageUrl: "https://elif.news/categorysa/92.html",
                extId: EXT_ID,
                message: "Failed to load resource: the server responded with a status of 403 ()",
                isFixtureRouteActive: false,
            }),
        ).toBe(false);

        expect(
            shouldRecordPageIssue({
                pageUrl: "https://example.com/watch",
                extId: EXT_ID,
                message:
                    "Error from unrelated extension chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/bg.js",
                locationUrl: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/content.js",
                isFixtureRouteActive: false,
            }),
        ).toBe(false);
    });
});

describe("ScreenshotRequestSchema", () => {
    test("accepts viewport, fullPage, element locator, and frame targets", () => {
        expect(ScreenshotRequestSchema.parse({ path: "out.png" })).toEqual({
            path: "out.png",
            fullPage: false,
            exact: false,
            nth: 0,
        });

        expect(ScreenshotRequestSchema.parse({ path: "full.png", fullPage: true })).toEqual({
            path: "full.png",
            fullPage: true,
            exact: false,
            nth: 0,
        });

        expect(
            ScreenshotRequestSchema.parse({
                path: "footer.png",
                selector: "footer",
                frame: "1",
                nth: 0,
            }),
        ).toEqual({
            path: "footer.png",
            fullPage: false,
            selector: "footer",
            frame: "1",
            exact: false,
            nth: 0,
        });
    });

    test("rejects combining fullPage with locator or frame options and rejects empty path", () => {
        expect(() =>
            ScreenshotRequestSchema.parse({
                path: "bad.png",
                fullPage: true,
                selector: "footer",
            }),
        ).toThrow(/Cannot combine --full-page/i);

        expect(() =>
            ScreenshotRequestSchema.parse({
                path: "bad.png",
                fullPage: true,
                role: "button",
                name: "Settings",
            }),
        ).toThrow(/Cannot combine --full-page/i);

        expect(() =>
            ScreenshotRequestSchema.parse({
                path: "bad.png",
                fullPage: true,
                frame: "1",
            }),
        ).toThrow(/Cannot combine --full-page/i);

        expect(() => ScreenshotRequestSchema.parse({ path: "" })).toThrow();
    });
});

describe("buildSmokePlaywrightArgs", () => {
    test("builds Playwright Test args with optional --json and --grep", () => {
        expect(
            buildSmokePlaywrightArgs({
                playwrightBin: "/bin/playwright",
                browser: "chrome",
                json: false,
            }),
        ).toEqual([process.execPath, "--bun", "/bin/playwright", "test", "--project=chromium"]);

        expect(
            buildSmokePlaywrightArgs({
                playwrightBin: "/bin/playwright",
                browser: "firefox",
                json: true,
                grep: "usage-tracking",
            }),
        ).toEqual([
            process.execPath,
            "--bun",
            "/bin/playwright",
            "test",
            "--project=firefox",
            "--reporter=json",
            "--grep",
            "usage-tracking",
        ]);

        expect(
            buildSmokePlaywrightArgs({
                playwrightBin: "/bin/playwright",
                browser: "chrome",
                json: false,
                grep: "   ",
            }),
        ).toEqual([process.execPath, "--bun", "/bin/playwright", "test", "--project=chromium"]);
    });
});
