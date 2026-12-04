import { afterEach, beforeEach, jest } from "bun:test";

import { toOrigin } from "@lib/domain";
import { fakeBrowser } from "@webext-core/fake-browser";

import { clearDatabaseData } from "@/db";
import { createDownloadDedup } from "@/entrypoints/background/downloadDedup";
import {
    type DownloadApi,
    type DownloadTrackerDeps,
    createDownloadTracker,
} from "@/entrypoints/background/downloadTracker";
import { createUsageIngestion } from "@/entrypoints/background/usageIngestion";
import type { CompletedRequestDetails } from "@/entrypoints/background/usageTracker";

export function origin(url: string) {
    const parsed = toOrigin(url);
    if (!parsed) throw new Error(`Invalid test origin: ${url}`);
    return parsed;
}

export const DEFAULT_TIME_ISO = "2026-11-25T00:00:00.000Z";
const DEFAULT_TIME_MS = Date.parse(DEFAULT_TIME_ISO);

export function makeDownloadItem(
    overrides: Partial<chrome.downloads.DownloadItem> & { id: number },
): chrome.downloads.DownloadItem {
    return {
        bytesReceived: 0,
        canResume: false,
        danger: "safe",
        exists: true,
        fileSize: -1,
        filename: "/downloads/file.bin",
        finalUrl: overrides.url ?? "https://cdn.example.com/file.bin",
        incognito: false,
        mime: "application/octet-stream",
        paused: false,
        referrer: "",
        startTime: DEFAULT_TIME_ISO,
        state: "in_progress",
        totalBytes: -1,
        url: "https://cdn.example.com/file.bin",
        ...overrides,
    };
}

export function makeWebRequestDetails(
    overrides: Partial<CompletedRequestDetails> = {},
): CompletedRequestDetails {
    return {
        documentLifecycle: "active",
        frameId: 0,
        frameType: "outermost_frame",
        method: "GET",
        parentFrameId: -1,
        requestId: "req-1",
        tabId: 1,
        timeStamp: DEFAULT_TIME_MS,
        type: "main_frame",
        url: "https://cdn.example.com/file.bin",
        fromCache: false,
        statusCode: 200,
        statusLine: "HTTP/1.1 200 OK",
        ...overrides,
    };
}

export class FakeDownloadsController {
    readonly items = new Map<number, chrome.downloads.DownloadItem>();
    private readonly createdListeners = new Set<(item: chrome.downloads.DownloadItem) => void>();
    private readonly changedListeners = new Set<(delta: chrome.downloads.DownloadDelta) => void>();
    private readonly erasedListeners = new Set<(downloadId: number) => void>();
    searchGate: Promise<void> | undefined;
    onSearchBlocked: (() => void) | undefined;

    readonly api: DownloadApi = {
        onCreated: {
            addListener: (cb) => {
                this.createdListeners.add(cb);
            },
            removeListener: (cb) => {
                this.createdListeners.delete(cb);
            },
        },
        onChanged: {
            addListener: (cb) => {
                this.changedListeners.add(cb);
            },
            removeListener: (cb) => {
                this.changedListeners.delete(cb);
            },
        },
        onErased: {
            addListener: (cb) => {
                this.erasedListeners.add(cb);
            },
            removeListener: (cb) => {
                this.erasedListeners.delete(cb);
            },
        },
        search: async (query) => {
            if (this.searchGate) {
                this.onSearchBlocked?.();
                await this.searchGate;
            }
            const results: chrome.downloads.DownloadItem[] = [];
            for (const item of this.items.values()) {
                if (query.id !== undefined && item.id !== query.id) continue;
                if (query.state !== undefined && item.state !== query.state) continue;
                results.push({ ...item });
            }
            return results;
        },
    };

    emitCreated(item: chrome.downloads.DownloadItem) {
        this.items.set(item.id, { ...item });
        for (const cb of this.createdListeners) cb({ ...item });
    }

    updateItem(id: number, patch: Partial<chrome.downloads.DownloadItem>) {
        const current = this.items.get(id);
        if (!current) throw new Error(`Unknown download id: ${id}`);
        this.items.set(id, { ...current, ...patch });
    }

    emitChanged(delta: chrome.downloads.DownloadDelta) {
        for (const cb of this.changedListeners) cb(delta);
    }

    emitErased(id: number) {
        this.items.delete(id);
        for (const cb of this.erasedListeners) cb(id);
    }
}

export function setupDownloadTrackerHarness() {
    const cleanups: Array<() => void> = [];

    beforeEach(() => {
        jest.useFakeTimers();
    });

    afterEach(async () => {
        while (cleanups.length > 0) cleanups.pop()?.();
        fakeBrowser.reset();
        await clearDatabaseData();
    });

    function createTestHarness(
        options: {
            controller?: FakeDownloadsController;
            trackerDeps?: Omit<DownloadTrackerDeps, "downloads">;
        } = {},
    ) {
        const controller = options.controller ?? new FakeDownloadsController();
        const ingestion = createUsageIngestion();
        const dedup = createDownloadDedup((tabUrl, bytes) => {
            ingestion.bufferTabUsage(tabUrl, bytes);
        });
        const tracker = createDownloadTracker(dedup, {
            downloads: controller.api,
            ...options.trackerDeps,
        });
        cleanups.push(() => {
            tracker.dispose();
            dedup.dispose();
        });
        return { controller, ingestion, dedup, tracker };
    }

    return { cleanups, createTestHarness };
}
