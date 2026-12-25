import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { findOlderDownload } from "../../../scripts/verify/browser/launch";

const cacheDir = mkdtempSync(join(tmpdir(), "tubesize-browsers-"));

function installBuild(folder: string) {
    const path = join(cacheDir, folder, "chrome-linux64", "chrome");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
    return path;
}

afterEach(() => {
    rmSync(cacheDir, { recursive: true, force: true });
});

describe("findOlderDownload", () => {
    const expected = join(cacheDir, "chromium-1260", "chrome-linux64", "chrome");

    test("picks the newest Chromium that Playwright downloaded before", () => {
        installBuild("chromium-999");
        const newest = installBuild("chromium-1255");
        installBuild("chromium_headless_shell-1258");

        expect(findOlderDownload(expected)).toBe(newest);
    });

    test("finds nothing when no Chromium was downloaded", () => {
        installBuild("firefox-1572");

        expect(findOlderDownload(expected)).toBeUndefined();
    });
});
