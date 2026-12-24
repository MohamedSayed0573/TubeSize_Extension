import type { BrowserContext, Page, Request } from "@playwright/test";

import { formatSiBytes } from "../cli/shared";
import { InconclusiveError } from "./types";

/**
 * Counts what the browser downloads and cuts its connection once `maxBytes` is
 * passed, so a live run cannot eat a metered connection.
 *
 * Finished requests are counted for the whole browser. Page downloads are also
 * counted as they arrive, so one large or cancelled download cannot slip past.
 * Cross-site iframes and the extension's worker only count per finished request,
 * so the limit can be passed by whatever those still have open.
 */
export async function createDataMeter(context: BrowserContext, maxBytes?: number) {
    let settledBytes = 0;
    const arriving = new Map<string, number>();
    let isStopped = false;
    const limit = Promise.withResolvers<never>();
    // Only rejects, and only matters to whoever is racing it at that moment.
    limit.promise.catch(() => undefined);

    const total = () => [...arriving.values()].reduce((sum, bytes) => sum + bytes, settledBytes);
    const limitError = () =>
        new InconclusiveError(
            `Stopped after downloading ${formatSiBytes(total())} (limit ${formatSiBytes(maxBytes ?? 0)}); raise it with --max-data`,
        );
    const enforceLimit = () => {
        if (isStopped || maxBytes === undefined || total() <= maxBytes) return;
        isStopped = true;
        limit.reject(limitError());
        void disconnect();
    };
    const disconnect = async () => {
        await context.setOffline(true).catch(() => undefined);
        // Going offline only blocks new requests. Leaving the page ends running ones.
        await Promise.allSettled(context.pages().map((page) => page.goto("about:blank")));
    };

    const onFinished = async (request: Request) => {
        const sizes = await request.sizes().catch(() => undefined);
        if (!sizes) return;
        settledBytes += sizes.responseBodySize + sizes.responseHeadersSize;
        enforceLimit();
    };

    let nextPageId = 0;
    const watchPage = async (page: Page) => {
        const pageId = nextPageId++;
        const cdp = await context.newCDPSession(page);
        const keyOf = (requestId: string) => `${pageId}:${requestId}`;
        cdp.on("Network.dataReceived", ({ requestId, encodedDataLength }) => {
            const key = keyOf(requestId);
            arriving.set(key, (arriving.get(key) ?? 0) + encodedDataLength);
            enforceLimit();
        });
        // `onFinished` counts these in full.
        cdp.on("Network.loadingFinished", ({ requestId }) => arriving.delete(keyOf(requestId)));
        cdp.on("Network.loadingFailed", ({ requestId }) => {
            settledBytes += arriving.get(keyOf(requestId)) ?? 0;
            arriving.delete(keyOf(requestId));
        });
        await cdp.send("Network.enable");
    };

    context.on("requestfinished", (request) => void onFinished(request));
    // A page can close before it is attached, and then it downloads nothing more.
    context.on("page", (page) => void watchPage(page).catch(() => undefined));
    await Promise.all(context.pages().map(watchPage));

    return {
        total,
        /** Runs `task`, rejecting as inconclusive as soon as the limit is passed. */
        async run<T>(task: () => Promise<T>): Promise<T> {
            if (isStopped) throw limitError();
            return await Promise.race([task(), limit.promise]);
        },
    };
}
