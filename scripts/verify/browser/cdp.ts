import { setTimeout as delay } from "node:timers/promises";

import {
    type Browser,
    type BrowserContext,
    type CDPSession,
    chromium,
    type Page,
    type Worker,
} from "@playwright/test";

export interface RuntimeIssue {
    source: "page" | "network" | "service-worker";
    level: "error" | "exception";
    message: string;
}

export interface PageIssueFilterContext {
    pageUrl: string;
    extId: string;
    message: string;
    locationUrl?: string;
    isFixtureRouteActive?: boolean;
}

function isLocalOrMockFixtureUrl(url: string): boolean {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
        const host = parsed.hostname.toLowerCase();
        return (
            host === "127.0.0.1" ||
            host === "localhost" ||
            host === "::1" ||
            host === "[::1]" ||
            host.endsWith(".mock.invalid")
        );
    } catch {
        return true;
    }
}

/**
 * Decides whether a `pageerror` or `console.error` event should be recorded as a runtime issue
 * when external-site noise filtering is enabled (interactive sessions).
 *
 * Keeps all extension pages, content-script errors/stacks (`chrome-extension://<extId>/`),
 * local fixture server pages, `.mock.invalid` pages, and active platform fixture routes;
 * drops unrelated third-party console noise on live external `http(s)://` sites.
 */
export function shouldRecordPageIssue(ctx: PageIssueFilterContext): boolean {
    const extOriginPrefix = `chrome-extension://${ctx.extId}/`;
    if (ctx.pageUrl.startsWith(extOriginPrefix)) return true;
    if (ctx.message.includes(extOriginPrefix)) return true;
    if (ctx.locationUrl?.startsWith(extOriginPrefix)) return true;
    if (ctx.isFixtureRouteActive) return true;
    if (isLocalOrMockFixtureUrl(ctx.pageUrl)) return true;
    return false;
}

export interface AttachPageListenersOptions {
    filterExternalPageIssues?: boolean;
    isFixtureRouteActive?: () => boolean;
}

const attachedPages = new WeakSet<Page>();
const contextRestoreDownloads = new WeakMap<BrowserContext, () => Promise<void>>();

export function registerDownloadRestorer(
    context: BrowserContext,
    restore: () => Promise<void>,
): void {
    contextRestoreDownloads.set(context, restore);
}

/**
 * Restores Chromium's download directory on the persistent browser CDP session.
 * `chromium.connectOverCDP()` registers its own `Browser.setDownloadBehavior` on its secondary
 * CDP session and deletes that temp directory on disconnect, which resets Chromium's download
 * behavior and would cause subsequent `download.saveAs()` calls on the main context to fail.
 */
async function restoreDownloadBehavior(context: BrowserContext): Promise<void> {
    await contextRestoreDownloads.get(context)?.();
}

export function attachPageListeners(
    p: Page,
    extId: string,
    issues: RuntimeIssue[],
    options?: AttachPageListenersOptions,
): void {
    if (attachedPages.has(p)) return;
    attachedPages.add(p);

    const filterExternal = Boolean(options?.filterExternalPageIssues);
    const shouldRecord = (message: string, locationUrl?: string): boolean => {
        if (!filterExternal) return true;
        return shouldRecordPageIssue({
            pageUrl: p.url(),
            extId,
            message,
            locationUrl,
            isFixtureRouteActive: options?.isFixtureRouteActive?.(),
        });
    };

    p.on("pageerror", (err) => {
        const message = err.stack ?? err.message;
        if (!shouldRecord(message)) return;
        issues.push({
            source: "page",
            level: "exception",
            message,
        });
    });
    p.on("console", (m) => {
        if (m.type() !== "error") return;
        const message = m.text();
        if (!shouldRecord(message, m.location().url)) return;
        issues.push({ source: "page", level: "error", message });
    });
    p.on("requestfailed", (req) => {
        const err = req.failure()?.errorText ?? "unknown";
        if (req.url().startsWith(`chrome-extension://${extId}/`) && err !== "net::ERR_ABORTED") {
            issues.push({
                source: "network",
                level: "error",
                message: `${req.url()}: ${err}`,
            });
        }
    });
}

interface CdpRemoteObject {
    type?: string;
    subtype?: string;
    value?: unknown;
    unserializableValue?: string;
    description?: string;
    preview?: {
        description?: string;
        properties?: Array<{ name: string; value?: string; type?: string }>;
        overflow?: boolean;
    };
}

interface CdpExceptionDetails {
    text?: string;
    url?: string;
    lineNumber?: number;
    columnNumber?: number;
    exception?: CdpRemoteObject;
}

interface CdpTargetMessage {
    id?: number;
    method?: string;
    error?: {
        code?: number;
        message?: string;
    };
    params?: {
        type?: string;
        args?: CdpRemoteObject[];
        exceptionDetails?: CdpExceptionDetails;
    };
}

function formatCdpRemoteObject(obj: CdpRemoteObject): string {
    if (typeof obj.description === "string" && obj.description.length > 0) {
        if (
            obj.type === "object" &&
            obj.subtype !== "error" &&
            obj.preview?.properties &&
            obj.preview.properties.length > 0
        ) {
            const props = obj.preview.properties
                .map((p) => `${p.name}: ${p.value ?? p.type ?? ""}`)
                .join(", ");
            return `{${props}${obj.preview.overflow ? ", …" : ""}}`;
        }
        return obj.description;
    }
    if (typeof obj.unserializableValue === "string") return obj.unserializableValue;
    if ("value" in obj) return String(obj.value);
    return obj.type ?? "unknown";
}

function formatCdpException(details: CdpExceptionDetails | undefined): string {
    if (!details) return "Uncaught service worker exception";
    const prefix = details.text?.trim() || "Uncaught";
    if (details.exception) {
        const detail = formatCdpRemoteObject(details.exception);
        if (detail && detail !== prefix) {
            return `${prefix}: ${detail}`;
        }
    }
    const loc =
        details.url !== undefined
            ? ` (${details.url}:${(details.lineNumber ?? 0) + 1}:${(details.columnNumber ?? 0) + 1})`
            : "";
    return `${prefix}${loc}`;
}

function formatCdpConsoleArgs(args: CdpRemoteObject[] | undefined): string {
    if (!args || args.length === 0) return "console.error()";
    return args.map(formatCdpRemoteObject).join(" ");
}

export interface ServiceWorkerMonitor {
    attachExisting: () => Promise<void>;
    setDownloadBehavior: (downloadPath: string) => Promise<void>;
    detach: () => Promise<void>;
}

/**
 * Captures MV3 service-worker uncaught exceptions, unhandled promise rejections, and
 * `console.error` calls via a browser-level CDP session (since Playwright's `Worker` and
 * `BrowserContext` `weberror` events do not surface MV3 service-worker exceptions).
 */
export async function createServiceWorkerMonitor(
    context: BrowserContext,
    workerUrl: string,
    issues: RuntimeIssue[],
): Promise<ServiceWorkerMonitor> {
    const browser = context.browser();
    if (!browser) {
        const attachedWorkers = new WeakSet<Worker>();
        const attachFallback = (w: Worker) => {
            if (w.url() !== workerUrl || attachedWorkers.has(w)) return;
            attachedWorkers.add(w);
            w.on("console", (m) => {
                if (m.type() === "error") {
                    issues.push({
                        source: "service-worker",
                        level: "error",
                        message: m.text(),
                    });
                }
            });
        };
        for (const w of context.serviceWorkers()) attachFallback(w);
        context.on("serviceworker", attachFallback);
        return {
            attachExisting: async () => {
                for (const w of context.serviceWorkers()) attachFallback(w);
            },
            setDownloadBehavior: async () => {},
            detach: async () => {},
        };
    }

    const cdp: CDPSession = await browser.newBrowserCDPSession();
    let detached = false;
    let nextMessageId = 1;
    const attachedTargetIds = new Set<string>();
    const activeSessions = new Map<string, string>();
    const inflight = new Map<string, Promise<void>>();
    const pendingEnable = new Map<
        string,
        (outcome: { ok: boolean; reason?: string; cancelled?: boolean }) => void
    >();

    const isTargetStillAlive = async (targetId: string): Promise<boolean> => {
        if (detached) return false;
        try {
            const { targetInfos } = await cdp.send("Target.getTargets");
            return targetInfos.some(
                (t) =>
                    t.targetId === targetId && t.type === "service_worker" && t.url === workerUrl,
            );
        } catch {
            return !detached;
        }
    };

    const attachTarget = (targetId: string): Promise<void> => {
        if (detached) return Promise.resolve();
        const existing = inflight.get(targetId);
        if (existing) return existing;
        if (attachedTargetIds.has(targetId)) return Promise.resolve();

        const promise = (async () => {
            attachedTargetIds.add(targetId);
            let sessionId: string | undefined;
            let pendingKey: string | undefined;
            try {
                const attached = await cdp.send("Target.attachToTarget", {
                    targetId,
                    flatten: false,
                });
                sessionId = attached.sessionId;
                if (detached) return;
                activeSessions.set(sessionId, targetId);
                const enableId = nextMessageId++;
                pendingKey = `${sessionId}:${enableId}`;
                const key = pendingKey;
                const enabled = new Promise<{
                    ok: boolean;
                    reason?: string;
                    cancelled?: boolean;
                }>((res) => {
                    const timer = setTimeout(() => {
                        pendingEnable.delete(key);
                        res({
                            ok: false,
                            reason: "Timed out waiting for Runtime.enable reply",
                        });
                    }, 5000);
                    pendingEnable.set(key, (outcome) => {
                        clearTimeout(timer);
                        pendingEnable.delete(key);
                        res(outcome);
                    });
                });
                await cdp.send("Target.sendMessageToTarget", {
                    sessionId,
                    message: JSON.stringify({
                        id: enableId,
                        method: "Runtime.enable",
                    }),
                });
                const outcome = await enabled;
                if (!outcome.ok) {
                    if (outcome.cancelled || detached) {
                        attachedTargetIds.delete(targetId);
                        activeSessions.delete(sessionId);
                        return;
                    }
                    throw new Error(outcome.reason ?? "Runtime.enable failed");
                }
            } catch (err) {
                if (pendingKey) {
                    pendingEnable.get(pendingKey)?.({ ok: false, cancelled: true });
                }
                if (sessionId) activeSessions.delete(sessionId);
                attachedTargetIds.delete(targetId);
                if (detached || !(await isTargetStillAlive(targetId))) {
                    return;
                }
                const message = err instanceof Error ? err.message : String(err);
                throw new Error(
                    `Failed to attach service-worker monitor to ${workerUrl}: ${message}`,
                    { cause: err },
                );
            } finally {
                inflight.delete(targetId);
            }
        })();

        inflight.set(targetId, promise);
        return promise;
    };

    cdp.on("Target.receivedMessageFromTarget", (ev) => {
        if (!activeSessions.has(ev.sessionId)) return;
        let msg: CdpTargetMessage;
        try {
            msg = JSON.parse(ev.message) as CdpTargetMessage;
        } catch {
            return;
        }
        if (typeof msg.id === "number") {
            const settle = pendingEnable.get(`${ev.sessionId}:${msg.id}`);
            if (settle) {
                if (msg.error) {
                    settle({
                        ok: false,
                        reason:
                            msg.error.message ??
                            `Runtime.enable CDP error ${msg.error.code ?? "unknown"}`,
                    });
                } else {
                    settle({ ok: true });
                }
            }
        }
        if (msg.method === "Runtime.exceptionThrown") {
            issues.push({
                source: "service-worker",
                level: "exception",
                message: formatCdpException(msg.params?.exceptionDetails),
            });
        } else if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
            issues.push({
                source: "service-worker",
                level: "error",
                message: formatCdpConsoleArgs(msg.params.args),
            });
        }
    });

    cdp.on("Target.detachedFromTarget", (ev) => {
        const targetId = activeSessions.get(ev.sessionId);
        activeSessions.delete(ev.sessionId);
        if (targetId) attachedTargetIds.delete(targetId);
        for (const [key, resolvePending] of pendingEnable) {
            if (key.startsWith(`${ev.sessionId}:`)) {
                resolvePending({ ok: false, cancelled: true });
            }
        }
    });

    const onTargetEvent = (ev: { targetInfo: { type: string; url: string; targetId: string } }) => {
        if (ev.targetInfo.type === "service_worker" && ev.targetInfo.url === workerUrl) {
            void attachTarget(ev.targetInfo.targetId).catch((err) => {
                if (detached) return;
                issues.push({
                    source: "service-worker",
                    level: "error",
                    message: err instanceof Error ? err.message : String(err),
                });
            });
        }
    };
    cdp.on("Target.targetCreated", onTargetEvent);
    cdp.on("Target.targetInfoChanged", onTargetEvent);

    await cdp.send("Target.setDiscoverTargets", { discover: true });

    const attachExisting = async () => {
        if (detached) return;
        const { targetInfos } = await cdp.send("Target.getTargets");
        const matches = targetInfos.filter(
            (t) => t.type === "service_worker" && t.url === workerUrl,
        );
        if (matches.length === 0) {
            throw new Error(`Service worker CDP target not found for ${workerUrl}`);
        }
        await Promise.all(matches.map((t) => attachTarget(t.targetId)));
    };

    const setDownloadBehavior = async (downloadPath: string) => {
        if (detached) return;
        await cdp.send("Browser.setDownloadBehavior", {
            behavior: "allowAndName",
            downloadPath,
            eventsEnabled: true,
        });
    };

    const detach = async () => {
        if (detached) return;
        detached = true;
        for (const resolvePending of pendingEnable.values()) {
            resolvePending({ ok: false, cancelled: true });
        }
        pendingEnable.clear();
        activeSessions.clear();
        attachedTargetIds.clear();
        await cdp.detach().catch(() => {});
    };

    return { attachExisting, setDownloadBehavior, detach };
}

async function collectPageTargetIds(cdpUrl: string): Promise<Set<string>> {
    const browser = await chromium.connectOverCDP(cdpUrl);
    try {
        const ids = await Promise.all(
            browser
                .contexts()
                .flatMap((c) => c.pages())
                .map(readPageTargetId),
        );
        return new Set(ids);
    } finally {
        await browser.close().catch(() => {});
    }
}

async function readPageTargetId(page: Page): Promise<string> {
    const session = await page.context().newCDPSession(page);
    try {
        const { targetInfo } = await session.send("Target.getTargetInfo");
        return targetInfo.targetId;
    } finally {
        await session.detach().catch(() => {});
    }
}

/**
 * Opens the toolbar popup via chrome.action.openPopup() and returns the page it created.
 * The popup lives in a browser window Playwright's persistent context does not attach to, so it
 * is discovered over a second CDP connection. Matching is by CDP target id: a regular popup.html
 * tab (e.g. `start --target popup`) shares the URL and must not be mistaken for the toolbar popup.
 */
async function openToolbarPopup(opts: {
    mainPage: Page;
    serviceWorker: Worker;
    cdpPort: number;
    extId: string;
    issues: RuntimeIssue[];
    timeoutMs?: number;
}): Promise<{
    popupPage: Page;
    cdpBrowser: Browser;
    openToTargetMs: number;
    startedAt: number;
    close: () => Promise<void>;
}> {
    const context = opts.mainPage.context();
    const cdpUrl = `http://127.0.0.1:${opts.cdpPort}`;
    const existingTargetIds = await collectPageTargetIds(cdpUrl);
    await restoreDownloadBehavior(context).catch(() => {});

    await opts.mainPage.bringToFront();
    const startedAt = performance.now();
    await opts.serviceWorker.evaluate(async () => await chrome.action.openPopup());

    const popupUrlPrefix = `chrome-extension://${opts.extId}/popup.html`;
    const deadline = Date.now() + (opts.timeoutMs ?? 5000);
    while (Date.now() < deadline) {
        await delay(50);
        const candidate = await chromium.connectOverCDP(cdpUrl);
        for (const page of candidate.contexts().flatMap((c) => c.pages())) {
            if (!page.url().startsWith(popupUrlPrefix)) continue;
            if (existingTargetIds.has(await readPageTargetId(page))) continue;
            attachPageListeners(page, opts.extId, opts.issues);
            let closed = false;
            const restoreOnce = () => restoreDownloadBehavior(context).catch(() => {});
            candidate.once("disconnected", () => {
                if (!closed) void restoreOnce();
            });
            const close = async () => {
                if (closed) return;
                closed = true;
                if (!page.isClosed()) await page.close().catch(() => {});
                await candidate.close().catch(() => {});
                await restoreOnce();
            };
            return {
                popupPage: page,
                cdpBrowser: candidate,
                openToTargetMs: performance.now() - startedAt,
                startedAt,
                close,
            };
        }
        await candidate.close().catch(() => {});
        await restoreDownloadBehavior(context).catch(() => {});
    }
    throw new Error("Timed out waiting for extension popup target.");
}

interface OpenedToolbarPopup {
    page: Page;
    openToTargetMs: number;
    startedAt: number;
}

export interface ToolbarPopupController {
    open(timeoutMs?: number): Promise<OpenedToolbarPopup>;
    withPopup<T>(
        fn: (popupPage: Page, timing: { openToTargetMs: number; startedAt: number }) => Promise<T>,
        timeoutMs?: number,
    ): Promise<T>;
    close(): Promise<void>;
    readonly activePage: Page | null;
}

export function createToolbarPopupController(opts: {
    getMainPage: () => Page;
    serviceWorker: Worker;
    cdpPort: number;
    extId: string;
    issues: RuntimeIssue[];
    defaultTimeoutMs?: number;
}): ToolbarPopupController {
    let active: { page: Page; close: () => Promise<void> } | null = null;

    const close = async () => {
        if (!active) return;
        const current = active;
        active = null;
        await current.close();
    };

    const open = async (timeoutMs?: number): Promise<OpenedToolbarPopup> => {
        await close();
        const opened = await openToolbarPopup({
            mainPage: opts.getMainPage(),
            serviceWorker: opts.serviceWorker,
            cdpPort: opts.cdpPort,
            extId: opts.extId,
            issues: opts.issues,
            timeoutMs: timeoutMs ?? opts.defaultTimeoutMs,
        });
        active = { page: opened.popupPage, close: opened.close };
        return {
            page: opened.popupPage,
            openToTargetMs: opened.openToTargetMs,
            startedAt: opened.startedAt,
        };
    };

    const withPopup = async <T>(
        fn: (popupPage: Page, timing: { openToTargetMs: number; startedAt: number }) => Promise<T>,
        timeoutMs?: number,
    ): Promise<T> => {
        const opened = await open(timeoutMs);
        try {
            return await fn(opened.page, {
                openToTargetMs: opened.openToTargetMs,
                startedAt: opened.startedAt,
            });
        } finally {
            await close();
        }
    };

    return {
        open,
        withPopup,
        close,
        get activePage() {
            return active && !active.page.isClosed() ? active.page : null;
        },
    };
}
