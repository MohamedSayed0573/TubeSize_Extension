import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { test as base, expect, type Page } from "@playwright/test";

import type { RuntimeIssue } from "../../browser";
import { readFixturePort } from "../../fixturePort";
import {
    type FixtureTarget,
    PAGE_BYTES,
    REALTIME_MODULE_WORKER_EXPECTED_BYTES,
    REALTIME_MODULE_WORKER_SENT_BYTES,
    REALTIME_WS_EXPECTED_BYTES,
    REALTIME_WS_SENT_BYTES,
    resolveFixtureTarget,
} from "../../fixtures";
import type { Traffic } from "../../seed";

export const USAGE_FLUSH_SETTLE_MS = 3_500;

export const smokeTest = base.extend<
    {
        fixtureTarget: (target: FixtureTarget) => {
            url: string;
            viewport: { width: number; height: number };
        };
    },
    { fixturePort: number }
>({
    fixturePort: [
        async ({}, use) => {
            await use(readFixturePort());
        },
        { scope: "worker" },
    ],
    fixtureTarget: async ({ fixturePort }, use) => {
        await use((target) => resolveFixtureTarget(target, fixturePort));
    },
});

/** What `fixture:usage-site` transfers when its "Run all usage paths" button is clicked. */
export const USAGE_SITE_DOWNLOADS: Traffic = { downloaded: 570_000, uploaded: 0 };

export const REALTIME_WS_TRAFFIC: Traffic = {
    downloaded: REALTIME_WS_EXPECTED_BYTES - REALTIME_WS_SENT_BYTES,
    uploaded: REALTIME_WS_SENT_BYTES,
};

export const REALTIME_WS_AND_WORKER_TRAFFIC: Traffic = {
    downloaded:
        REALTIME_WS_TRAFFIC.downloaded +
        REALTIME_MODULE_WORKER_EXPECTED_BYTES -
        REALTIME_MODULE_WORKER_SENT_BYTES,
    uploaded: REALTIME_WS_TRAFFIC.uploaded + REALTIME_MODULE_WORKER_SENT_BYTES,
};

/** Waits until only the HTML file of the page just opened is counted, and returns its size. */
export async function expectPageCounted(
    page: Page,
    readToday: () => Promise<Traffic>,
): Promise<number> {
    const html = await (await page.request.get(page.url())).body();
    await expect
        .poll(readToday, { timeout: 8_000, message: `the HTML file of ${page.url()}` })
        .toMatchObject({ downloaded: html.byteLength, uploaded: 0 });
    return html.byteLength;
}

/** Runs in the page. */
async function loadInEachWay(address: string): Promise<void> {
    const loadWithXhr = () =>
        new Promise((done) => {
            const request = new XMLHttpRequest();
            request.open("GET", address);
            request.addEventListener("loadend", done);
            request.send();
        });
    await Promise.all([fetch(address).then((response) => response.text()), loadWithXhr()]);
    const source = `fetch("${address}").then((r) => r.text()).then(() => postMessage("done"));`;
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
    await new Promise((done) => worker.addEventListener("message", done));
}

/** Loads compressed text in each way a page can, and checks that its downloaded size counts. */
export async function expectCompressedSizeCounted(
    page: Page,
    readToday: () => Promise<Traffic>,
): Promise<void> {
    const before = await readToday();
    const url = new URL("compressed", page.url());
    const headers = (await page.request.get(url.href)).headers();
    const compressedBytes = Number(headers["x-compressed-bytes"]);
    // The same server under another name is another site, which hides that it compressed the text.
    const otherSiteUrl = new URL(url);
    otherSiteUrl.hostname = "localhost";
    await page.evaluate(loadInEachWay, url.href);
    await page.evaluate(loadInEachWay, otherSiteUrl.href);
    await expect
        .poll(readToday, { timeout: 8_000, message: "six compressed responses" })
        .toMatchObject({
            downloaded: before.downloaded + 6 * compressedBytes,
            uploaded: before.uploaded,
        });
}

/** Serves 10 MB slowly and states its size, which `Bun.serve` does not do for a stream. */
async function startSlowServer() {
    const chunk = Buffer.alloc(50_000);
    const chunkCount = 200;
    const server = createServer((_request, response) => {
        response.writeHead(200, {
            "content-type": "application/octet-stream",
            "content-length": chunk.byteLength * chunkCount,
            "cache-control": "no-store",
            "access-control-allow-origin": "*",
        });
        let sent = 0;
        const timer = setInterval(() => {
            response.write(chunk);
            sent += 1;
            if (sent === chunkCount) response.end();
        }, 20);
        response.on("close", () => clearInterval(timer));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("No port");
    return { url: `http://127.0.0.1:${address.port}/`, stop: () => server.close() };
}

/** Stops downloads halfway in each way a page can, and checks that what had arrived counts once. */
export async function expectCancelledDownloadsCounted(
    page: Page,
    readToday: () => Promise<Traffic>,
): Promise<void> {
    const before = await readToday();
    const server = await startSlowServer();
    const readBytes = await page.evaluate(async (url) => {
        const ENOUGH = 300_000;
        const readSome = async (stop: "abort" | "cancel") => {
            const controller = new AbortController();
            const { body } = await fetch(`${url}?${stop}`, { signal: controller.signal });
            const reader = body!.getReader();
            let bytes = 0;
            while (bytes < ENOUGH) bytes += (await reader.read()).value?.byteLength ?? 0;
            if (stop === "abort") controller.abort();
            else await reader.cancel();
            return bytes;
        };
        const loadSome = () =>
            new Promise<number>((done) => {
                const request = new XMLHttpRequest();
                request.open("GET", `${url}?xhr`);
                request.addEventListener("progress", ({ loaded }) => {
                    if (loaded < ENOUGH) return;
                    // Not at once: the extension may not have seen this event yet.
                    setTimeout(() => {
                        request.abort();
                        done(loaded);
                    });
                });
                request.send();
            });
        const all = await Promise.all([
            readSome("abort"),
            // A video player stops several parts of one file together.
            readSome("cancel"),
            readSome("cancel"),
            loadSome(),
        ]);
        return all.reduce((sum, bytes) => sum + bytes, 0);
    }, server.url);
    server.stop();
    const expected = { downloaded: before.downloaded + readBytes, uploaded: before.uploaded };
    await expect
        .poll(readToday, { timeout: 8_000, message: "the part that arrived of four downloads" })
        .toMatchObject(expected);
    await delay(USAGE_FLUSH_SETTLE_MS);
    expect(await readToday()).toMatchObject(expected);
}

/** Opens pages that arrive in different ways, and checks that each transfer counts exactly once. */
export async function expectPagesCountedOnce(
    page: Page,
    readToday: () => Promise<Traffic>,
): Promise<void> {
    const pageUrl = new URL("page", page.url());
    await page.goto("about:blank");
    // The page just left sends a last beacon.
    await delay(USAGE_FLUSH_SETTLE_MS);
    const before = await readToday();
    const open = async (kind: keyof typeof PAGE_BYTES) => {
        pageUrl.searchParams.set("kind", kind);
        await page.goto(pageUrl.href, { waitUntil: "load" });
    };
    await open("with-length");
    await open("without-length");
    await open("with-iframe");

    // The iframe is another copy of the page without a length.
    const expected = Object.values(PAGE_BYTES).reduce<number>(
        (sum, bytes) => sum + bytes,
        PAGE_BYTES["without-length"],
    );
    const readAdded = async () => {
        const { downloaded, uploaded } = await readToday();
        return {
            downloaded: downloaded - before.downloaded,
            uploaded: uploaded - before.uploaded,
        };
    };
    await expect
        .poll(readAdded, { timeout: 8_000, message: "each page counted once" })
        .toEqual({ downloaded: expected, uploaded: 0 });
    await delay(USAGE_FLUSH_SETTLE_MS);
    expect(await readAdded()).toEqual({ downloaded: expected, uploaded: 0 });
}

/**
 * Runs every upload path of the open `fixture:usage-site` page. Then waits until the uploaded side
 * has grown by exactly the bytes the server received, and the downloaded side only by the page that
 * the submitted form opens.
 */
export async function expectOnlyUploadsAdded(
    page: Page,
    readToday: () => Promise<Traffic>,
): Promise<void> {
    const uploadedBytesUrl = new URL("uploaded-bytes", page.url()).href;
    const readServerBytes = async (): Promise<number> => {
        const response = await page.request.get(uploadedBytesUrl);
        return await response.json();
    };
    const serverBefore = await readServerBytes();
    const before = await readToday();

    await page.locator("#btn-uploads").click();
    await expect(page.locator("#usage-status")).toContainText("Uploads done");
    await page.locator('#upload-form input[type="file"]').setInputFiles({
        name: "holiday.zip",
        mimeType: "application/zip",
        buffer: Buffer.alloc(300_000),
    });
    await page.locator('#upload-form button[type="submit"]').click();
    await page.waitForURL("**/upload-form");
    const formPage = await (await page.request.get(new URL("usage-site", page.url()).href)).body();

    expect(await readServerBytes()).toBeGreaterThan(serverBefore + 450_000);
    // Read both each time: the beacon the page sends as it closes arrives last.
    await expect
        .poll(
            async () => {
                const { downloaded, uploaded } = await readToday();
                const received = (await readServerBytes()) - serverBefore;
                return {
                    extraDownloaded: downloaded - before.downloaded,
                    uploadedMinusReceived: uploaded - before.uploaded - received,
                };
            },
            { timeout: 8_000, message: "the uploaded side grew by what the server received" },
        )
        .toEqual({ extraDownloaded: formPage.byteLength, uploadedMinusReceived: 0 });
}

export function resolveExtDir(envVar: string, outputDir: "chrome-mv3" | "firefox-mv3"): string {
    return (
        process.env[envVar] ??
        resolve(import.meta.dirname, "..", "..", "..", "..", ".output", outputDir)
    );
}

export function readLaunchTimeoutMs(): number {
    return Number(process.env.TUBESIZE_LAUNCH_TIMEOUT_MS ?? 30_000);
}

export async function useSessionWithIssueChecks<
    S extends { issues: RuntimeIssue[]; close(): Promise<void> },
>(
    session: S,
    browserLabel: string,
    prepare: (session: S) => Promise<void>,
    use: (session: S) => Promise<void>,
): Promise<void> {
    try {
        await prepare(session);
        expect(
            session.issues,
            `Unexpected ${browserLabel} extension startup runtime issue(s)`,
        ).toEqual([]);
        await use(session);
        expect(
            session.issues,
            `Unexpected trailing ${browserLabel} extension runtime issue(s)`,
        ).toEqual([]);
    } finally {
        await session.close();
    }
}

export function expectNoNewIssues(issues: RuntimeIssue[], browserLabel: string): void {
    expect(issues.splice(0), `Unexpected ${browserLabel} extension runtime issue(s)`).toEqual([]);
}

export { expect };
