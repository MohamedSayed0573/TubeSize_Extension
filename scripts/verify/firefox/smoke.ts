import { inspectUiReadiness, type UiReadinessResult, withManagedSession } from "../browser";
import {
    FIXTURE_WEBSOCKET_HANDLER,
    handleUsageFixtureRequest,
    installPlatformRoutes,
    REALTIME_MODULE_WORKER_EXPECTED_BYTES,
    REALTIME_WS_EXPECTED_BYTES,
    resolveFixtureTarget,
    upgradeFixtureWebSocket,
} from "../fixtures";
import { pollUntil, type SmokeReport, type SmokeStepResult } from "../smoke";
import {
    clearFirefoxDbAndBadge,
    type FirefoxExtensionSession,
    launchFirefoxExtension,
    readFirefoxDbAndBadge,
} from "./browser";

const EXPECTED_USAGE_BYTES = 570_000;

interface FirefoxUiProbeResult extends UiReadinessResult {
    text: string;
}

const FIREFOX_UI_PROBE_EXPR = `(() => {
    const s = (${inspectUiReadiness.toString()})();
    const text = (document.getElementById("root")?.innerText || "").replace(/\\s+/g, " ").trim();
    return { ...s, text };
})()`;

/** Opens an extension UI page in a new tab, polls until ready, and verifies no error boundary rendered. */
async function probeUiPage(
    session: FirefoxExtensionSession,
    opts: {
        urlSubstring: string;
        tabUrl: string;
        requiredTexts: readonly string[];
        description: string;
    },
): Promise<{ tabId: number; state: FirefoxUiProbeResult }> {
    const tabId = await session.evalBg<number>(
        `(async () => {
            const tab = await browser.tabs.create({ url: browser.runtime.getURL(${JSON.stringify(opts.tabUrl)}) });
            return tab.id;
        })()`,
    );
    const state = await pollUntil(
        () =>
            session.evalInUrlTarget<FirefoxUiProbeResult>(opts.urlSubstring, FIREFOX_UI_PROBE_EXPR),
        (s) =>
            (s.textLength > 0 && s.hasErrorBoundary) ||
            (s.ready &&
                !s.hasErrorBoundary &&
                opts.requiredTexts.every((expected) => s.text.includes(expected))),
        { timeoutMs: 8_000, description: opts.description },
    );
    if (!state.ready || state.hasErrorBoundary) {
        throw new Error(
            state.hasErrorBoundary
                ? `${opts.urlSubstring} rendered error boundary: ${state.text}`
                : `${opts.urlSubstring} did not become ready`,
        );
    }
    return { tabId, state };
}

export async function runFirefoxSmoke(opts: {
    extDir: string;
    timeoutMs: number;
}): Promise<SmokeReport> {
    const suiteStartedAt = performance.now();

    return await withManagedSession(async (ctl) => {
        const server = Bun.serve({
            hostname: "127.0.0.1",
            port: 0,
            websocket: FIXTURE_WEBSOCKET_HANDLER,
            fetch(req, srv) {
                if (upgradeFixtureWebSocket(req, srv)) return undefined;
                return handleUsageFixtureRequest(req) ?? new Response("Not found", { status: 404 });
            },
        });
        ctl.registerCleanup(() => server.stop(true));
        const serverPort = server.port ?? 0;
        if (!serverPort) throw new Error("Firefox smoke fixture server failed to bind.");

        const session = await launchFirefoxExtension(ctl, opts.extDir, opts.timeoutMs);
        const { context, page, issues, addon } = session;
        await installPlatformRoutes(context);

        const steps: SmokeStepResult[] = [];
        const runStep = async (name: string, fn: () => Promise<string>) => {
            const startedAt = performance.now();
            const issueStart = issues.length;
            let detail = "";
            let error: string | undefined;
            try {
                detail = await fn();
            } catch (err) {
                error = err instanceof Error ? err.message : String(err);
            }
            const stepIssues = issues.slice(issueStart);
            if (!error && stepIssues.length > 0) {
                error = `${stepIssues.length} runtime issue(s): ${stepIssues.map((i) => `${i.source}/${i.level}: ${i.message}`).join("; ")}`;
            }
            steps.push({
                name,
                passed: !error,
                durationMs: Math.round(performance.now() - startedAt),
                detail,
                ...(error ? { error } : undefined),
                issues: stepIssues,
            });
        };

        // 1. MV3 boot, permissions parity, and clean background state
        await runStep("firefox-boot-and-perms", async () => {
            if (addon.backgroundScriptStatus !== "RUNNING") {
                throw new Error(
                    `Expected Firefox backgroundScriptStatus="RUNNING", got ${String(addon.backgroundScriptStatus)}`,
                );
            }
            if ((addon.warnings?.length ?? 0) > 0) {
                throw new Error(`Unexpected manifest warnings: ${JSON.stringify(addon.warnings)}`);
            }
            const perms = await session.evalBg<{
                permissions: string[];
                origins: string[];
            }>(`browser.permissions.getAll()`);
            if (perms.permissions.includes("favicon")) {
                throw new Error(
                    "Firefox build should not request Chromium-only favicon permission.",
                );
            }
            if (perms.permissions.includes("downloads")) {
                throw new Error(
                    "Firefox build should not grant optional downloads permission by default.",
                );
            }
            for (const required of ["activeTab", "alarms", "scripting", "storage", "webRequest"]) {
                if (!perms.permissions.includes(required)) {
                    throw new Error(`Missing Firefox permission "${required}"`);
                }
            }
            const optionalPermissions = await session.evalBg<string[]>(
                `browser.runtime.getManifest().optional_permissions ?? []`,
            );
            if (!optionalPermissions.includes("downloads")) {
                throw new Error(
                    `Expected optional_permissions to include "downloads", got ${JSON.stringify(optionalPermissions)}`,
                );
            }
            if (!perms.origins.includes("<all_urls>")) {
                throw new Error(
                    `Missing <all_urls> host permission: ${JSON.stringify(perms.origins)}`,
                );
            }
            return `MV3 event page RUNNING, ${perms.permissions.length} required permissions (no favicon, optional downloads), <all_urls> granted`;
        });

        // 2. Usage tracking (webRequest without extraHeaders + MAIN/ISOLATED observers + downloads)
        await runStep("usage-tracking", async () => {
            await clearFirefoxDbAndBadge(session);
            const target = resolveFixtureTarget("fixture:usage-site", serverPort);
            const origin = new URL(target.url).origin;
            await page.goto(target.url, { waitUntil: "domcontentloaded" });
            await page.locator("#btn-all").click();
            await page.waitForFunction(
                () =>
                    (document.getElementById("usage-status")?.textContent ?? "").includes(
                        "Done: 570000 bytes expected",
                    ),
                undefined,
                { timeout: 10_000 },
            );

            const snap1 = await pollUntil(
                () => readFirefoxDbAndBadge(session),
                (s) => s.todayUsage[origin] === EXPECTED_USAGE_BYTES && s.badge === "570K",
                {
                    timeoutMs: 8_000,
                    description: `todayUsage[${origin}] === ${EXPECTED_USAGE_BYTES} and badge === "570K"`,
                },
            );

            const [fileDownload] = await Promise.all([
                page.waitForEvent("download", { timeout: 5_000 }),
                page.locator("#btn-download").click(),
            ]);
            const fileFailure = await fileDownload.failure();
            if (fileFailure) {
                throw new Error(`Expected file download to complete, failed: ${fileFailure}`);
            }
            await page.waitForFunction(
                () =>
                    (document.getElementById("usage-status")?.textContent ?? "").includes(
                        "Download 200000 triggered",
                    ),
                undefined,
                { timeout: 5_000 },
            );

            const [blobDownload] = await Promise.all([
                page.waitForEvent("download", { timeout: 5_000 }),
                page.locator("#btn-blob-download").click(),
            ]);
            const blobFailure = await blobDownload.failure();
            if (blobFailure) {
                throw new Error(`Expected blob download to complete, failed: ${blobFailure}`);
            }
            await page.waitForFunction(
                () =>
                    (document.getElementById("usage-status")?.textContent ?? "").includes(
                        "Blob download 100000 triggered",
                    ),
                undefined,
                { timeout: 5_000 },
            );
            // Wait past usageIngestion's 3s auto-flush interval so any leaked download bytes surface here.
            await Bun.sleep(3_500);
            const snap2 = await readFirefoxDbAndBadge(session);
            if (snap2.todayUsage[origin] !== EXPECTED_USAGE_BYTES) {
                throw new Error(
                    `Expected ${EXPECTED_USAGE_BYTES} B while optional downloads permission is not granted, got ${String(snap2.todayUsage[origin])}`,
                );
            }
            if (snap2.badge !== "570K") {
                throw new Error(
                    `Expected badge "570K" while optional downloads permission is not granted, got ${JSON.stringify(snap2.badge)}`,
                );
            }
            return `${EXPECTED_USAGE_BYTES.toLocaleString("en-US")} B recorded for ${origin} (optional downloads not granted, file & blob downloads skipped), badge "${snap1.badge}"`;
        });

        // 3. Realtime WebSocket + module blob Worker tracking in Firefox MAIN world
        await runStep("realtime-ws-and-worker", async () => {
            await clearFirefoxDbAndBadge(session);
            const target = resolveFixtureTarget("fixture:realtime-call", serverPort);
            const origin = new URL(target.url).origin;
            await page.goto(target.url, { waitUntil: "domcontentloaded" });

            await page.locator("#btn-ws").click();
            await page.waitForFunction(
                (expected: number) =>
                    (document.getElementById("ws-status")?.textContent ?? "").includes(
                        `WebSocket ${expected} done`,
                    ),
                REALTIME_WS_EXPECTED_BYTES,
                { timeout: 10_000 },
            );

            await page.locator("#btn-module-worker").click();
            await page.waitForFunction(
                (expected: number) =>
                    (document.getElementById("worker-status")?.textContent ?? "").includes(
                        `Module worker ${expected} done`,
                    ),
                REALTIME_MODULE_WORKER_EXPECTED_BYTES,
                { timeout: 10_000 },
            );

            const expectedTotal =
                REALTIME_WS_EXPECTED_BYTES + REALTIME_MODULE_WORKER_EXPECTED_BYTES;
            const snap = await pollUntil(
                () => readFirefoxDbAndBadge(session),
                (s) => s.todayUsage[origin] === expectedTotal,
                {
                    timeoutMs: 8_000,
                    description: `todayUsage[${origin}] === ${expectedTotal} after WS + module worker`,
                },
            );
            return `WS ${REALTIME_WS_EXPECTED_BYTES.toLocaleString("en-US")} B + module worker ${REALTIME_MODULE_WORKER_EXPECTED_BYTES.toLocaleString("en-US")} B recorded, badge "${snap.badge}"`;
        });

        // 4. YouTube VOD Shadow DOM toaster + .ytp-quality-menu injection
        await runStep("youtube-vod-content", async () => {
            const target = resolveFixtureTarget("fixture:youtube-vod", serverPort);
            await page.goto(target.url, { waitUntil: "load" });
            await page.waitForFunction(
                () => (document.querySelector("video")?.videoHeight ?? 0) > 0,
                undefined,
                { timeout: 10_000 },
            );
            await page.getByRole("button", { name: "Set video 2160p" }).click();

            const toastHost = page.locator("#TubeSize-Toast-Host");
            await toastHost.waitFor({ state: "visible", timeout: 10_000 });
            const toastText = (await toastHost.locator(".container").innerText()).trim();
            if (!/\b2160p\b/.test(toastText) || !/\b500\b/.test(toastText)) {
                throw new Error(`Unexpected Firefox toast content: ${toastText}`);
            }
            await toastHost.getByRole("button", { name: "OK", exact: true }).click();
            await toastHost.waitFor({ state: "hidden", timeout: 5_000 });

            await page.getByRole("button", { name: "Open Quality Menu" }).click();
            await page
                .locator(".ytp-quality-menu .tubesize-quality-menu-panel")
                .first()
                .waitFor({ state: "visible", timeout: 10_000 });
            const badges = await page
                .locator(".ytp-quality-menu .tubesize-quality-menu-panel")
                .allTextContents();
            if (!badges.some((b) => b.includes("100.92 MB"))) {
                throw new Error(
                    `Expected 100.92 MB badge in Firefox quality menu, got ${JSON.stringify(badges)}`,
                );
            }
            return `toaster triggered & dismissed, ${badges.length} quality menu badges injected (100.92 MB @ 1080p)`;
        });

        // 5. Extension UI pages (Dashboard + Popup) render cleanly via Firefox moz-extension://
        await runStep("firefox-ui-pages", async () => {
            const dash = await probeUiPage(session, {
                urlSubstring: "dashboard.html",
                tabUrl: "dashboard.html#/daily",
                requiredTexts: ["TODAY", "LIFETIME"],
                description: "Firefox Dashboard overview settle",
            });
            const popup = await probeUiPage(session, {
                urlSubstring: "popup.html",
                tabUrl: "popup.html#/",
                requiredTexts: ["TubeSize", "Settings", "Dashboard"],
                description: "Firefox Popup shell settle",
            });

            await session.evalBg(`browser.tabs.remove([${dash.tabId}, ${popup.tabId}])`);
            return `Dashboard (${dash.state.text.length} chars) and Popup (${popup.state.text.length} chars) rendered cleanly`;
        });

        const passed = steps.every((s) => s.passed) && issues.length === 0;
        return {
            passed,
            extId: session.extId,
            totalDurationMs: Math.round(performance.now() - suiteStartedAt),
            steps,
            issues,
        };
    });
}
