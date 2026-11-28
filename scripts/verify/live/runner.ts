import type { Page } from "playwright-core";

import { launchExtension, openToolbarPopup, type RuntimeIssue, waitForSettle } from "../browser";
import { applySeed } from "../seed";
import {
    InconclusiveError,
    type LiveCheck,
    type LiveCheckContext,
    type LiveCheckResult,
    type LiveCheckStatus,
    type LiveReport,
    NETWORK_INCONCLUSIVE_RE,
} from "./types";

const BOT_OR_AUTH_GATE_RE =
    /just a moment\.\.\.|verify you are human|attention required!\s*\|\s*cloudflare|sign in to confirm you.?re not a bot|checking your browser before accessing/i;

function isExtensionIssue(issue: RuntimeIssue, extId: string): boolean {
    if (issue.source === "service-worker" || issue.source === "network") return true;
    return issue.message.includes(`chrome-extension://${extId}/`);
}

async function navigateLivePage(page: Page, url: string, timeoutMs: number): Promise<void> {
    let response;
    try {
        response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (NETWORK_INCONCLUSIVE_RE.test(msg)) {
            throw new InconclusiveError(`Network unreachable or timed out loading ${url}: ${msg}`);
        }
        throw err;
    }

    const status = response?.status();
    if (
        status !== undefined &&
        (status === 401 || status === 403 || status === 429 || status >= 500)
    ) {
        throw new InconclusiveError(`Upstream returned HTTP ${status} for ${url}`);
    }

    await waitForSettle(page, Math.min(timeoutMs, 6_000));

    const gateCheck = await page.evaluate(() => {
        const title = document.title || "";
        const sample = (document.body?.innerText || "").slice(0, 1200);
        return `${title}\n${sample}`;
    });
    if (BOT_OR_AUTH_GATE_RE.test(gateCheck)) {
        throw new InconclusiveError(`Blocked by upstream bot check or sign-in gate at ${url}`);
    }
}

export async function runLiveChecks(opts: {
    extDir: string;
    timeoutMs: number;
    checks: readonly LiveCheck[];
}): Promise<LiveReport> {
    const suiteStartedAt = performance.now();
    let launchPromise: Promise<Awaited<ReturnType<typeof launchExtension>>> | null = null;
    let browser: Awaited<ReturnType<typeof launchExtension>> | null = null;
    let closePopupFn: (() => Promise<void>) | null = null;
    let cleanupPromise: Promise<void> | null = null;
    let interrupted = false;
    let signalExitScheduled = false;

    const closeActivePopup = async () => {
        if (!closePopupFn) return;
        const close = closePopupFn;
        closePopupFn = null;
        await close();
    };

    const cleanup = (): Promise<void> => {
        if (cleanupPromise) return cleanupPromise;
        cleanupPromise = (async () => {
            await closeActivePopup();
            if (launchPromise) {
                try {
                    browser = await launchPromise;
                } catch {
                    // launchExtension cleans up its ephemeral profile on failure.
                }
                launchPromise = null;
            }
            if (browser) {
                await browser.close();
                browser = null;
            }
        })();
        return cleanupPromise;
    };

    const onSignal = (sig: NodeJS.Signals) => {
        interrupted = true;
        if (signalExitScheduled) return;
        signalExitScheduled = true;
        void cleanup().finally(() => {
            process.exit(sig === "SIGINT" ? 130 : 143);
        });
    };
    process.on("SIGINT", onSignal);
    process.on("SIGTERM", onSignal);

    try {
        const extraArgs = [...new Set(opts.checks.flatMap((check) => check.extraArgs ?? []))];
        launchPromise = launchExtension(opts.extDir, opts.timeoutMs, {
            enableCdp: true,
            ...(extraArgs.length > 0 ? { extraArgs } : {}),
        });
        browser = await launchPromise;
        launchPromise = null;
        if (interrupted) {
            await cleanup();
            process.exit(130);
        }

        const {
            extId,
            context,
            page: mainPage,
            serviceWorker,
            cdpPort,
            issues: browserIssues,
        } = browser;
        if (!cdpPort) {
            throw new Error("CDP port was not assigned for live validation session.");
        }

        await applySeed(serviceWorker, "empty");
        await serviceWorker.evaluate(async () => {
            await chrome.storage.sync.set({
                language: "en",
                advancedView: false,
                toasterEnabled: false,
            });
        });

        const popupIssues: RuntimeIssue[] = [];
        const allExtensionIssues: RuntimeIssue[] = [];

        const withToolbarPopup = async <T>(fn: (popupPage: Page) => Promise<T>): Promise<T> => {
            await closeActivePopup();
            const opened = await openToolbarPopup({
                mainPage,
                serviceWorker,
                cdpPort,
                extId,
                issues: popupIssues,
                timeoutMs: 8_000,
            });
            closePopupFn = opened.close;
            try {
                return await fn(opened.popupPage);
            } finally {
                await closeActivePopup();
            }
        };

        const checks: LiveCheckResult[] = [];
        const navTimeoutMs = Math.min(opts.timeoutMs, 20_000);

        for (const check of opts.checks) {
            const startedAt = performance.now();
            const browserIssueStart = browserIssues.length;
            const popupIssueStart = popupIssues.length;

            let status: LiveCheckStatus = "passed";
            let detail = "";
            let resolvedUrl = check.url;
            let error: string | undefined;

            const ctx: LiveCheckContext = {
                context,
                page: mainPage,
                serviceWorker,
                extId,
                timeoutMs: navTimeoutMs,
                navigate: (url) => {
                    resolvedUrl = url;
                    return navigateLivePage(mainPage, url, navTimeoutMs);
                },
                withToolbarPopup,
            };

            try {
                const verified = await check.run(ctx);
                detail = verified.detail;
                if (verified.url) resolvedUrl = verified.url;
            } catch (err) {
                if (err instanceof InconclusiveError) {
                    status = "inconclusive";
                    error = err.message;
                } else {
                    status = "failed";
                    error = err instanceof Error ? err.message : String(err);
                }
            } finally {
                await closeActivePopup();
            }

            const stepExtIssues = [
                ...browserIssues
                    .slice(browserIssueStart)
                    .filter((issue) => isExtensionIssue(issue, extId)),
                ...popupIssues.slice(popupIssueStart),
            ];
            allExtensionIssues.push(...stepExtIssues);

            if (status === "passed" && stepExtIssues.length > 0) {
                status = "failed";
                error = `${stepExtIssues.length} extension runtime issue(s): ${stepExtIssues.map((i) => `${i.source}/${i.level}: ${i.message}`).join("; ")}`;
            }

            checks.push({
                name: check.name,
                kind: check.kind,
                url: resolvedUrl,
                status,
                durationMs: Math.round(performance.now() - startedAt),
                detail,
                ...(error ? { error } : {}),
                issues: stepExtIssues,
            });
        }

        const hasFailed =
            checks.some((c) => c.status === "failed") || allExtensionIssues.length > 0;
        const hasInconclusive = checks.some((c) => c.status === "inconclusive");
        const status: LiveCheckStatus = hasFailed
            ? "failed"
            : hasInconclusive
              ? "inconclusive"
              : "passed";

        return {
            status,
            extId,
            totalDurationMs: Math.round(performance.now() - suiteStartedAt),
            checks,
            issues: allExtensionIssues,
        };
    } finally {
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        await cleanup();
    }
}
