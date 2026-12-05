const CONTENT_DISPOSITION_HEADER = "content-disposition";
const ATTACHMENT_DISPOSITION_RE = /^\s*attachment(?:\s*;|\s*$)/i;
export const DOWNLOAD_DEDUP_FINISHED_TTL_MS = 2_000;
const MAX_RECENT_FINISHED = 256;

type WebRequestCandidate = Pick<chrome.webRequest.OnCompletedDetails, "url" | "type">;

export interface DownloadDedup {
    setActive(active: boolean): void;
    track(downloadId: number, urls: ReadonlyArray<string | undefined>): void;
    finish(downloadId: number, urls?: ReadonlyArray<string | undefined>): void;
    remove(downloadId: number): void;
    interceptWebRequest(details: WebRequestCandidate): boolean;
    dispose(): void;
}

interface ActiveDownloadEntry {
    urls: Set<string>;
    matched: boolean;
}

export function collectUrls(urls: ReadonlyArray<string | undefined>): string[] {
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

function isCandidateType(type: WebRequestCandidate["type"]): boolean {
    return type === "main_frame" || type === "sub_frame" || type === "other";
}

export function createDownloadDedup(): DownloadDedup {
    const activeDownloads = new Map<number, ActiveDownloadEntry>();
    const recentlyFinished = new Map<string, number>();
    let isActive = false;
    let isDisposed = false;

    function pruneFinished(currentTime: number) {
        for (const [url, expiresAt] of recentlyFinished) {
            if (expiresAt <= currentTime) recentlyFinished.delete(url);
        }
    }

    function matchActiveUrl(url: string): boolean {
        for (const entry of activeDownloads.values()) {
            if (entry.urls.has(url)) {
                entry.matched = true;
                return true;
            }
        }
        return false;
    }

    function setActive(active: boolean) {
        if (isDisposed || isActive === active) return;
        isActive = active;
        if (!active) {
            activeDownloads.clear();
            recentlyFinished.clear();
        }
    }

    function track(downloadId: number, urls: ReadonlyArray<string | undefined>) {
        if (isDisposed || !isActive) return;
        const cleanUrls = collectUrls(urls);
        if (cleanUrls.length === 0) return;

        let entry = activeDownloads.get(downloadId);
        if (!entry) {
            entry = { urls: new Set<string>(), matched: false };
            activeDownloads.set(downloadId, entry);
        }
        for (const url of cleanUrls) entry.urls.add(url);
    }

    function finish(downloadId: number, urls: ReadonlyArray<string | undefined> = []) {
        const active = activeDownloads.get(downloadId);
        activeDownloads.delete(downloadId);
        if (isDisposed || !isActive) return;

        const allUrls = collectUrls([...(active?.urls ?? []), ...urls]);
        if (allUrls.length === 0) return;

        if (active?.matched) return;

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

    function remove(downloadId: number) {
        activeDownloads.delete(downloadId);
    }

    function interceptWebRequest(details: WebRequestCandidate): boolean {
        if (isDisposed || !isActive || !isCandidateType(details.type)) return false;

        if (matchActiveUrl(details.url)) return true;

        pruneFinished(Date.now());
        return recentlyFinished.delete(details.url);
    }

    function dispose() {
        if (isDisposed) return;
        isDisposed = true;
        activeDownloads.clear();
        recentlyFinished.clear();
    }

    return {
        setActive,
        track,
        finish,
        remove,
        interceptWebRequest,
        dispose,
    };
}
