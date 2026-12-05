import type { Origin } from "@app-types/types";
import { toOrigin } from "@lib/domain";

import { MAX_SAFE_BYTES } from "@/db";

import { isExtensionUrl } from "./ingestion";

export const DOWNLOAD_DEDUP_FINISHED_TTL_MS = 2_000;
const MAX_RECENT_FINISHED = 256;
const CONTENT_DISPOSITION_HEADER = "content-disposition";
const ATTACHMENT_DISPOSITION_RE = /^\s*attachment(?:\s*;|\s*$)/i;

type WebRequestCandidate = Pick<chrome.webRequest.OnCompletedDetails, "url" | "type">;

interface ActiveDownloadEntry {
    urls: Set<string>;
    matched: boolean;
}

export interface DownloadApi {
    onCreated: Pick<typeof chrome.downloads.onCreated, "addListener" | "removeListener">;
    onChanged: Pick<typeof chrome.downloads.onChanged, "addListener" | "removeListener">;
    onErased?: Pick<typeof chrome.downloads.onErased, "addListener" | "removeListener">;
    search: (query: chrome.downloads.DownloadQuery) => Promise<chrome.downloads.DownloadItem[]>;
}

export interface DownloadTrackerDeps {
    downloads?: DownloadApi;
    recordDownloadUsage: (origin: Origin, bytes: number) => Promise<void>;
}

export interface DownloadTracker {
    isDownloadRequest(details: WebRequestCandidate): boolean;
    whenIdle(): Promise<void>;
    dispose(): void;
}

type DownloadOriginSource = Pick<chrome.downloads.DownloadItem, "url" | "referrer"> & {
    finalUrl?: string;
};

function toWebOrigin(url: string | undefined): Origin | undefined {
    if (!url) return undefined;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
        return toOrigin(parsed.origin);
    } catch {
        return undefined;
    }
}

function sanitizeBytes(value: number | undefined): number {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return 0;
    return Math.min(Math.floor(value), MAX_SAFE_BYTES);
}

function resolveDownloadOrigin(item: DownloadOriginSource): Origin | undefined {
    const targetOrigin = toWebOrigin(item.finalUrl) ?? toWebOrigin(item.url);
    if (!targetOrigin || isExtensionUrl(item.referrer)) return undefined;
    return toWebOrigin(item.referrer) ?? targetOrigin;
}

function isCandidateType(type: WebRequestCandidate["type"]): boolean {
    return type === "main_frame" || type === "sub_frame" || type === "other";
}

function collectUrls(urls: ReadonlyArray<string | undefined>): string[] {
    const out: string[] = [];
    for (const url of urls) {
        if (typeof url === "string" && url.length > 0 && !out.includes(url)) {
            out.push(url);
        }
    }
    return out;
}

export function isAttachmentNavigation(
    details: Pick<chrome.webRequest.OnCompletedDetails, "type" | "responseHeaders">,
): boolean {
    if (!isCandidateType(details.type)) return false;
    return (
        details.responseHeaders?.some(
            (candidate) =>
                candidate.name.toLowerCase() === CONTENT_DISPOSITION_HEADER &&
                typeof candidate.value === "string" &&
                ATTACHMENT_DISPOSITION_RE.test(candidate.value),
        ) ?? false
    );
}

export function createDownloadTracker(deps: DownloadTrackerDeps): DownloadTracker {
    const downloads: DownloadApi = deps.downloads ?? chrome.downloads;
    const activeDownloads = new Map<number, ActiveDownloadEntry>();
    const recentlyFinished = new Map<string, number>();

    let isDisposed = false;
    let operationQueue: Promise<void> = Promise.resolve();

    function pruneFinished(currentTime: number) {
        for (const [url, expiresAt] of recentlyFinished) {
            if (expiresAt <= currentTime) recentlyFinished.delete(url);
        }
    }

    function trackUrls(downloadId: number, urls: ReadonlyArray<string | undefined>) {
        if (isDisposed) return;
        const cleanUrls = collectUrls(urls);
        if (cleanUrls.length === 0) return;

        let entry = activeDownloads.get(downloadId);
        if (!entry) {
            entry = { urls: new Set<string>(), matched: false };
            activeDownloads.set(downloadId, entry);
        }
        for (const url of cleanUrls) entry.urls.add(url);
    }

    function finishUrls(downloadId: number, urls: ReadonlyArray<string | undefined> = []) {
        const active = activeDownloads.get(downloadId);
        activeDownloads.delete(downloadId);
        if (isDisposed || active?.matched) return;

        const allUrls = collectUrls([...(active?.urls ?? []), ...urls]);
        if (allUrls.length === 0) return;

        const currentTime = Date.now();
        pruneFinished(currentTime);
        const expiresAt = currentTime + DOWNLOAD_DEDUP_FINISHED_TTL_MS;
        for (const url of allUrls) {
            recentlyFinished.delete(url);
            recentlyFinished.set(url, expiresAt);
        }
        while (recentlyFinished.size > MAX_RECENT_FINISHED) {
            const oldest = recentlyFinished.keys().next().value;
            if (oldest === undefined) break;
            recentlyFinished.delete(oldest);
        }
    }

    function isDownloadRequest(details: WebRequestCandidate): boolean {
        if (isDisposed || !isCandidateType(details.type)) return false;

        for (const entry of activeDownloads.values()) {
            if (entry.urls.has(details.url)) {
                entry.matched = true;
                return true;
            }
        }

        pruneFinished(Date.now());
        return recentlyFinished.delete(details.url);
    }

    function enqueue(task: () => Promise<void>) {
        const previous = operationQueue;
        operationQueue = (async () => {
            await previous;
            if (isDisposed) return;
            try {
                await task();
            } catch (err) {
                console.error("Download tracking operation failed:", err);
            }
        })();
    }

    async function recordTerminalItem(item: chrome.downloads.DownloadItem) {
        const origin = resolveDownloadOrigin(item);
        const urls = [item.finalUrl, item.url];
        if (!origin) {
            activeDownloads.delete(item.id);
            return;
        }

        const bytes = sanitizeBytes(item.bytesReceived);
        finishUrls(item.id, urls);
        if (bytes > 0) {
            await deps.recordDownloadUsage(origin, bytes);
        }
    }

    const onCreated = (item: chrome.downloads.DownloadItem) => {
        if (isDisposed || !resolveDownloadOrigin(item)) return;
        trackUrls(item.id, [item.finalUrl, item.url]);
        if (item.state === "complete" || item.state === "interrupted") {
            enqueue(() => recordTerminalItem(item));
        }
    };

    const onChanged = (delta: chrome.downloads.DownloadDelta) => {
        if (isDisposed) return;
        const updatedUrls = collectUrls([delta.finalUrl?.current, delta.url?.current]);
        if (updatedUrls.length > 0 && activeDownloads.has(delta.id)) {
            trackUrls(delta.id, updatedUrls);
        }

        const nextState = delta.state?.current;
        if (nextState !== "complete" && nextState !== "interrupted") return;

        enqueue(async () => {
            const found = await downloads.search({ id: delta.id });
            const [item] = found;
            if (!item || isDisposed) return;
            await recordTerminalItem(item);
        });
    };

    const onErased = (downloadId: number) => {
        activeDownloads.delete(downloadId);
    };

    downloads.onCreated.addListener(onCreated);
    downloads.onChanged.addListener(onChanged);
    downloads.onErased?.addListener(onErased);

    return {
        isDownloadRequest,
        whenIdle() {
            return operationQueue;
        },
        dispose() {
            if (isDisposed) return;
            isDisposed = true;
            activeDownloads.clear();
            recentlyFinished.clear();
            downloads.onCreated.removeListener(onCreated);
            downloads.onChanged.removeListener(onChanged);
            downloads.onErased?.removeListener(onErased);
        },
    };
}
