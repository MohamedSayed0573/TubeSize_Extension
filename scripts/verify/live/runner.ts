import type { Page } from "@playwright/test";

import {
    createToolbarPopupController,
    launchExtension,
    type RuntimeIssue,
    waitForSettle,
    withManagedSession,
} from "../browser";
import { applySeed } from "../seed";
import { createDataMeter } from "./dataMeter";
import {
    BotGateError,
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
        throw new BotGateError(`Blocked by upstream bot check or sign-in gate at ${url}`);
    }
}

export async function runLiveChecks(opts: {
    extDir: string;
    timeoutMs: number;
    checks: readonly LiveCheck[];
    maxDataBytes?: number;
}): Promise<LiveReport> {
    const suiteStartedAt = performance.now();
    return await withManagedSession(async (ctl) => {
        const extraArgs = [...new Set(opts.checks.flatMap((check) => check.extraArgs ?? []))];
        const browser = await launchExtension(ctl, opts.extDir, opts.timeoutMs, {
            enableCdp: true,
            ...(extraArgs.length > 0 && { extraArgs }),
        });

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

        const meter = await createDataMeter(context, opts.maxDataBytes);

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

        const popupController = createToolbarPopupController({
            getMainPage: () => mainPage,
            serviceWorker,
            cdpPort,
            extId,
            issues: popupIssues,
            defaultTimeoutMs: 8_000,
        });
        ctl.registerCleanup(() => popupController.close());

        const withToolbarPopup = async <T>(fn: (popupPage: Page) => Promise<T>): Promise<T> =>
            await popupController.withPopup((popupPage) => fn(popupPage));

        const checks: LiveCheckResult[] = [];
        const navTimeoutMs = Math.min(opts.timeoutMs, 20_000);

        for (const check of opts.checks) {
            const startedAt = performance.now();
            const dataStart = meter.total();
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
                const verified = await meter.run(() => check.run(ctx));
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
                await popupController.close();
                // Stop the previous check's player so a live stream left
                // buffering cannot starve the next check's network.
                await mainPage.goto("about:blank").catch(() => undefined);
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
                dataBytes: meter.total() - dataStart,
                detail,
                ...(error ? { error } : undefined),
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
            totalDataBytes: meter.total(),
            checks,
            issues: allExtensionIssues,
        };
    });
}
