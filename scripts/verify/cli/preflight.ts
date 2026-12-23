import { existsSync } from "node:fs";
import { join, relative } from "node:path";

import { findChromiumExecutable, getLatestMtimeMs } from "../browser";
import { findFirefoxExecutable } from "../firefox/browser";
import type { BrowserTarget } from "../protocol";
import { EXT_DIR, FIREFOX_EXT_DIR, out, ROOT } from "./shared";

export interface PreflightOptions {
    browser: BrowserTarget;
    build: boolean;
    checkStale: boolean;
    json?: boolean;
    /** Checkout whose build is used; defaults to this one. */
    root?: string;
}

export type PreflightResult =
    | {
          ok: true;
          extDir: string;
          buildCmd: string;
          executablePath: string;
          manifestPath: string;
          stale: boolean;
      }
    | {
          ok: false;
          exitCode: 1 | 2;
          message?: string;
      };

function emitInconclusive(msg: string, json: boolean): { ok: false; exitCode: 2; message: string } {
    if (json) process.stderr.write(`${msg}\n`);
    else out(msg);
    return { ok: false, exitCode: 2, message: msg };
}

export function ensureVerifyPrereqs(opts: PreflightOptions): PreflightResult {
    const isFirefox = opts.browser === "firefox";
    const root = opts.root ?? ROOT;
    const extDir = join(root, relative(ROOT, isFirefox ? FIREFOX_EXT_DIR : EXT_DIR));
    const buildCmd = isFirefox ? "build:firefox" : "build";
    const json = opts.json ?? false;

    if (opts.build) {
        const b = Bun.spawnSync({
            cmd: ["bun", "run", buildCmd],
            cwd: root,
            stdout: json ? "pipe" : "inherit",
            stderr: "inherit",
        });
        if (b.exitCode !== 0) {
            if (json && b.stdout && b.stdout.length > 0) {
                process.stderr.write(b.stdout);
            }
            return { ok: false, exitCode: 1 };
        }
    }

    const executablePath = isFirefox ? findFirefoxExecutable() : findChromiumExecutable();
    if (!executablePath) {
        return emitInconclusive(
            isFirefox
                ? 'INCONCLUSIVE: Firefox not found (run "bunx playwright install firefox" or set FIREFOX_PATH).'
                : 'INCONCLUSIVE: Chromium not found (run "bunx playwright install chromium" or set CHROME_PATH).',
            json,
        );
    }

    const manifestPath = join(extDir, "manifest.json");
    if (!existsSync(manifestPath)) {
        return emitInconclusive(
            `INCONCLUSIVE: Missing ${relative(root, manifestPath)} — run "bun run ${buildCmd}" or pass --build.`,
            json,
        );
    }

    const stale = !opts.build && getLatestMtimeMs(join(root, "src")) > getLatestMtimeMs(extDir);
    if (opts.checkStale && stale) {
        return emitInconclusive(
            `INCONCLUSIVE: Build is STALE — run "bun run ${buildCmd}" or pass --build.`,
            json,
        );
    }

    return {
        ok: true,
        extDir,
        buildCmd,
        executablePath,
        manifestPath,
        stale,
    };
}
