import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import {
    type BrowserContext,
    chromium,
    type Page,
    type Worker,
    type WorkerInfo,
} from "@playwright/test";

import {
    buildExtensionPagePath,
    DASHBOARD_ROUTES,
    POPUP_ROUTES,
} from "../../../src/shared/extension/routes";
import CONFIG from "../../../src/shared/utils/constants";
import {
    attachPageListeners,
    createServiceWorkerMonitor,
    registerDownloadRestorer,
    type RuntimeIssue,
    type ServiceWorkerMonitor,
} from "./cdp";

export const MEDIA_CACHE_PREFIXES: readonly string[] = [...CONFIG.PLATFORMS, "generic"].map(
    (platform) => `${platform}:`,
);

export async function readMediaCacheKeys(serviceWorker: Worker): Promise<string[]> {
    return await serviceWorker.evaluate(async (prefixes: readonly string[]) => {
        const all = await chrome.storage.local.get(null);
        return Object.keys(all)
            .filter((key) => prefixes.some((prefix) => key.startsWith(prefix)))
            .toSorted();
    }, MEDIA_CACHE_PREFIXES);
}

export async function clearMediaCacheKeys(serviceWorker: Worker): Promise<void> {
    await serviceWorker.evaluate(async (prefixes: readonly string[]) => {
        const all = await chrome.storage.local.get(null);
        const keys = Object.keys(all).filter((key) =>
            prefixes.some((prefix) => key.startsWith(prefix)),
        );
        if (keys.length > 0) await chrome.storage.local.remove(keys);
    }, MEDIA_CACHE_PREFIXES);
}

function computeExtensionId(extDir: string): string {
    return createHash("sha256")
        .update(resolve(extDir))
        .digest("hex")
        .slice(0, 32)
        .split("")
        .map((c) => String.fromCharCode(c.charCodeAt(0) + (c >= "a" ? 10 : 49)))
        .join("");
}

export function findChromiumExecutable(): string | null {
    if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
        return process.env.CHROME_PATH;
    }
    const playwrightDefault = chromium.executablePath();
    if (playwrightDefault && existsSync(playwrightDefault)) {
        return playwrightDefault;
    }
    const lookupCmd = process.platform === "win32" ? "where" : "which";
    for (const bin of ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser"]) {
        const res = spawnSync(lookupCmd, [bin], { encoding: "utf8" });
        const found = res.status === 0 ? res.stdout.trim().split(/\r?\n/)[0] : "";
        if (found && existsSync(found)) return found;
    }
    return null;
}

export function getLatestMtimeMs(dir: string): number {
    if (!existsSync(dir)) return 0;
    let latest = 0;
    const stack = [dir];
    while (stack.length > 0) {
        const cur = stack.pop()!;
        const st = statSync(cur);
        if (st.isDirectory()) {
            for (const entry of readdirSync(cur)) stack.push(join(cur, entry));
        } else if (st.mtimeMs > latest) {
            latest = st.mtimeMs;
        }
    }
    return latest;
}

export function resolveTargetUrl(
    extId: string,
    raw: string,
): {
    url: string;
    viewport?: { width: number; height: number };
} {
    const extBase = `chrome-extension://${extId}/`;
    // Neutral page that loads no extension UI (e.g. so a first perf run is genuinely cold).
    if (raw === "blank") return { url: "about:blank" };
    const today = new Intl.DateTimeFormat("en-CA").format(new Date());
    if (raw === "popup")
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "popup", path: POPUP_ROUTES.home })}`,
            viewport: { width: 420, height: 600 },
        };
    if (raw === "settings")
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "popup", path: POPUP_ROUTES.settings })}`,
            viewport: { width: 420, height: 640 },
        };
    if (raw === "dashboard" || raw === "daily")
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "dashboard", path: DASHBOARD_ROUTES.daily })}`,
            viewport: { width: 1280, height: 800 },
        };
    if (raw === "sites" || raw === "week" || raw === "month" || raw === "lifetime")
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "dashboard", path: `/${raw}` })}`,
            viewport: { width: 1280, height: 800 },
        };
    if (raw === "today")
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "dashboard", path: `/${today}` })}`,
            viewport: { width: 1280, height: 800 },
        };
    if (raw.startsWith("date:"))
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "dashboard", path: `/${raw.slice(5)}` })}`,
            viewport: { width: 1280, height: 800 },
        };
    if (raw.startsWith("platform:"))
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "dashboard", path: `/platform/${raw.slice(9)}` })}`,
            viewport: { width: 1280, height: 800 },
        };
    if (raw.startsWith("site:"))
        return {
            url: `${extBase}${buildExtensionPagePath({ page: "dashboard", path: `/site/${encodeURIComponent(raw.slice(5))}` })}`,
            viewport: { width: 1280, height: 800 },
        };
    if (raw.startsWith("#/"))
        return {
            url: `${extBase}dashboard.html${raw}`,
            viewport: { width: 1280, height: 800 },
        };
    if (/^(chrome-extension|https?):\/\//.test(raw)) return { url: raw };
    return { url: `${extBase}${raw.replace(/^\/+/, "")}` };
}

const MANAGED_SESSION_BRAND: unique symbol = Symbol("ManagedSessionContext");

export interface ManagedSessionContext {
    readonly [MANAGED_SESSION_BRAND]: true;
    readonly interrupted: boolean;
    registerCleanup: (fn: () => Promise<void> | void) => void;
    trackLaunch: <R extends { close: () => Promise<void> }>(promise: Promise<R>) => Promise<R>;
}

/**
 * Coordinates signal handling (`SIGINT`/`SIGTERM`), in-flight browser launch tracking,
 * and LIFO resource cleanup for verification runners.
 */
export async function withManagedSession<T>(
    fn: (ctl: ManagedSessionContext) => Promise<T>,
): Promise<T> {
    let interrupted = false;
    let signalExitScheduled = false;
    let cleanupPromise: Promise<void> | null = null;
    let pendingLaunch: Promise<{ close: () => Promise<void> }> | null = null;
    const cleanups: Array<() => Promise<void> | void> = [];

    const runCleanup = (): Promise<void> => {
        if (cleanupPromise) return cleanupPromise;
        cleanupPromise = (async () => {
            if (pendingLaunch) {
                try {
                    await pendingLaunch;
                } catch {
                    // Launchers clean up their own ephemeral profiles on failure.
                }
                pendingLaunch = null;
            }
            for (let i = cleanups.length - 1; i >= 0; i--) {
                try {
                    await cleanups[i]?.();
                } catch {
                    // Best-effort LIFO teardown.
                }
            }
        })();
        return cleanupPromise;
    };

    const onSignal = (sig: NodeJS.Signals) => {
        interrupted = true;
        if (signalExitScheduled) return;
        signalExitScheduled = true;
        void runCleanup().finally(() => {
            process.exit(sig === "SIGINT" ? 130 : 143);
        });
    };

    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);

    const ctl: ManagedSessionContext = {
        [MANAGED_SESSION_BRAND]: true,
        get interrupted() {
            return interrupted;
        },
        registerCleanup(cleanupFn) {
            cleanups.push(cleanupFn);
        },
        async trackLaunch<R extends { close: () => Promise<void> }>(
            promise: Promise<R>,
        ): Promise<R> {
            let registered = false;
            const tracked = promise.then((resource) => {
                if (!registered) {
                    registered = true;
                    cleanups.push(() => resource.close());
                }
                return resource;
            });
            pendingLaunch = tracked;
            try {
                const resource = await tracked;
                pendingLaunch = null;
                if (interrupted) {
                    await runCleanup();
                    throw new Error("Session interrupted during launch.");
                }
                return resource;
            } catch (err) {
                pendingLaunch = null;
                throw err;
            }
        },
    };

    try {
        return await fn(ctl);
    } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        await runCleanup();
    }
}

export async function getFreePort(): Promise<number> {
    return await new Promise((res, rej) => {
        const srv = createServer();
        srv.once("error", rej);
        srv.listen(0, "127.0.0.1", () => {
            const addr = srv.address();
            const port = typeof addr === "object" && addr ? addr.port : 0;
            srv.close((err) => (err ? rej(err) : res(port)));
        });
    });
}

export type ManagedLifecycle = ManagedSessionContext | WorkerInfo;

export function isManagedSessionContext(ctl: ManagedLifecycle): ctl is ManagedSessionContext {
    return MANAGED_SESSION_BRAND in ctl;
}

export interface ChromiumExtensionSession {
    extId: string;
    profileDir: string;
    context: BrowserContext;
    page: Page;
    serviceWorker: Worker;
    cdpPort?: number;
    issues: RuntimeIssue[];
    close: () => Promise<void>;
}

export async function launchExtension(
    ctl: ManagedLifecycle,
    extDir: string,
    timeoutMs = 30_000,
    options?: {
        enableCdp?: boolean;
        extraArgs?: string[];
        filterExternalPageIssues?: boolean;
        isFixtureRouteActive?: () => boolean;
    },
): Promise<ChromiumExtensionSession> {
    const promise = launchExtensionImpl(extDir, timeoutMs, options);
    return isManagedSessionContext(ctl) ? await ctl.trackLaunch(promise) : await promise;
}

/**
 * Every session is a fresh install, so the extension opens its welcome tab in front. Waits for it, then
 * closes it so sessions start with their own page as the active tab.
 */
async function closeWelcomeTab(
    context: BrowserContext,
    extId: string,
    timeoutMs: number,
): Promise<void> {
    const url = `chrome-extension://${extId}/${buildExtensionPagePath({ page: "welcome" })}`;
    const isWelcomeTab = (page: Page) => page.url() === url;
    const welcomeTab =
        context.pages().find(isWelcomeTab) ??
        (await context.waitForEvent("page", { predicate: isWelcomeTab, timeout: timeoutMs }));
    await welcomeTab.close();
}

async function launchExtensionImpl(
    extDir: string,
    timeoutMs = 30_000,
    options?: {
        enableCdp?: boolean;
        extraArgs?: string[];
        filterExternalPageIssues?: boolean;
        isFixtureRouteActive?: () => boolean;
    },
): Promise<ChromiumExtensionSession> {
    const absExt = resolve(extDir);
    const chromePath = findChromiumExecutable();
    if (!chromePath)
        throw new Error("Chromium not found. Set CHROME_PATH or install Playwright Chromium.");

    const extId = computeExtensionId(absExt);
    // Avoid Linux 108-byte Unix socket path limit when TMPDIR is deeply nested.
    const safeTmp =
        // eslint-disable-next-line bun/no-literal-temp-dir -- short /tmp fallback avoids 108-byte Unix socket path limit
        process.platform !== "win32" && tmpdir().length > 40 && existsSync("/tmp")
            ? // eslint-disable-next-line bun/no-literal-temp-dir -- short /tmp fallback avoids 108-byte Unix socket path limit
              "/tmp"
            : tmpdir();
    const profileDir = mkdtempSync(join(safeTmp, "ts-verify-"));
    let context: BrowserContext | null = null;
    let closed = false;
    let serviceWorkerMonitor: ServiceWorkerMonitor | null = null;
    const close = async () => {
        if (closed) return;
        closed = true;
        if (serviceWorkerMonitor) {
            await serviceWorkerMonitor.detach().catch(() => {});
        }
        if (context) {
            try {
                await context.close();
            } catch {
                // Context already closed.
            }
        }
        try {
            rmSync(profileDir, { recursive: true, force: true });
        } catch {
            // Best-effort ephemeral profile cleanup.
        }
    };

    try {
        const downloadsDir = join(profileDir, "downloads");
        mkdirSync(downloadsDir, { recursive: true });
        const cdpPort = options?.enableCdp ? await getFreePort() : undefined;

        const usePlaywrightChromium = chromePath === chromium.executablePath();
        const launchedContext = await chromium.launchPersistentContext(profileDir, {
            ...(usePlaywrightChromium
                ? { channel: "chromium", headless: true }
                : { executablePath: chromePath, headless: false }),
            args: [
                ...(usePlaywrightChromium ? [] : ["--headless=new"]),
                ...(cdpPort ? [`--remote-debugging-port=${cdpPort}`] : []),
                `--disable-extensions-except=${absExt}`,
                `--load-extension=${absExt}`,
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-gpu",
                ...(options?.extraArgs ?? []),
            ],
            env: { ...process.env, TMPDIR: safeTmp },
            viewport: { width: 1280, height: 800 },
            deviceScaleFactor: 2,
            acceptDownloads: true,
            downloadsPath: downloadsDir,
        });
        context = launchedContext;

        const workerUrl = `chrome-extension://${extId}/background.js`;
        const issues: RuntimeIssue[] = [];
        serviceWorkerMonitor = await createServiceWorkerMonitor(launchedContext, workerUrl, issues);
        const monitor = serviceWorkerMonitor;
        registerDownloadRestorer(launchedContext, () => monitor.setDownloadBehavior(downloadsDir));

        const serviceWorker =
            launchedContext.serviceWorkers().find((w) => w.url() === workerUrl) ??
            (await launchedContext.waitForEvent("serviceworker", {
                predicate: (w) => w.url() === workerUrl,
                timeout: timeoutMs,
            }));
        await serviceWorkerMonitor.attachExisting();
        await closeWelcomeTab(launchedContext, extId, timeoutMs);

        const listenerOpts = options?.filterExternalPageIssues
            ? {
                  filterExternalPageIssues: true,
                  isFixtureRouteActive: options.isFixtureRouteActive,
              }
            : undefined;
        for (const p of launchedContext.pages()) {
            attachPageListeners(p, extId, issues, listenerOpts);
        }
        launchedContext.on("page", (p) => attachPageListeners(p, extId, issues, listenerOpts));
        const page = launchedContext.pages()[0] ?? (await launchedContext.newPage());

        return {
            extId,
            profileDir,
            context: launchedContext,
            page,
            serviceWorker,
            cdpPort,
            issues,
            close,
        };
    } catch (err) {
        await close();
        throw err;
    }
}
