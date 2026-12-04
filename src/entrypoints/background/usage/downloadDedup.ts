const CONTENT_DISPOSITION_HEADER = "content-disposition";
const ATTACHMENT_DISPOSITION_RE = /^\s*attachment(?:\s*;|\s*$)/i;
export const DOWNLOAD_DEDUP_HOLD_MS = 500;
export const DOWNLOAD_DEDUP_FINISHED_TTL_MS = 2_000;
const MAX_RECENT_FINISHED = 256;

type WebRequestCandidate = Pick<chrome.webRequest.OnCompletedDetails, "url" | "type">;

export interface DownloadDedup {
    setActive(active: boolean): void;
    track(downloadId: number, urls: ReadonlyArray<string | undefined>): void;
    finish(downloadId: number, urls?: ReadonlyArray<string | undefined>): void;
    remove(downloadId: number): void;
    interceptWebRequest(
        details: WebRequestCandidate,
        tabUrl: string,
        bytes: number,
        frameUrl?: string,
    ): boolean;
    dispose(): void;
}

interface ActiveDownloadEntry {
    urls: Set<string>;
    matched: boolean;
}

interface HeldRequest {
    url: string;
    tabUrl: string;
    frameUrl?: string;
    bytes: number;
    timer: ReturnType<typeof setTimeout>;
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

export function createDownloadDedup(
    onRelease: (tabUrl: string, bytes: number, frameUrl?: string) => void,
): DownloadDedup {
    const activeDownloads = new Map<number, ActiveDownloadEntry>();
    const recentlyFinished = new Map<string, number>();
    const held: HeldRequest[] = [];
    let isActive = false;
    let isDisposed = false;

    function pruneFinished(currentTime: number) {
        for (const [url, expiresAt] of recentlyFinished) {
            if (expiresAt <= currentTime) recentlyFinished.delete(url);
        }
    }

    function cancelHeldMatching(urls: ReadonlyArray<string>): boolean {
        if (urls.length === 0 || held.length === 0) return false;
        let cancelled = false;
        for (let i = held.length - 1; i >= 0; i -= 1) {
            const entry = held[i]!;
            if (!urls.includes(entry.url)) continue;
            clearTimeout(entry.timer);
            held.splice(i, 1);
            cancelled = true;
        }
        return cancelled;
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
            const released = held.splice(0, held.length);
            for (const entry of released) {
                clearTimeout(entry.timer);
                onRelease(entry.tabUrl, entry.bytes, entry.frameUrl);
            }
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
        if (cancelHeldMatching(cleanUrls)) {
            entry.matched = true;
        }
    }

    function finish(downloadId: number, urls: ReadonlyArray<string | undefined> = []) {
        const active = activeDownloads.get(downloadId);
        activeDownloads.delete(downloadId);
        if (isDisposed || !isActive) return;

        const allUrls = collectUrls([...(active?.urls ?? []), ...urls]);
        if (allUrls.length === 0) return;

        const cancelled = cancelHeldMatching(allUrls);
        if (cancelled || active?.matched) return;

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

    function interceptWebRequest(
        details: WebRequestCandidate,
        tabUrl: string,
        bytes: number,
        frameUrl?: string,
    ): boolean {
        if (isDisposed || !isActive || !isCandidateType(details.type)) return false;

        if (matchActiveUrl(details.url)) return true;

        pruneFinished(Date.now());
        if (recentlyFinished.delete(details.url)) return true;

        const entry: HeldRequest = {
            url: details.url,
            tabUrl,
            frameUrl,
            bytes,
            timer: setTimeout(() => {
                const idx = held.indexOf(entry);
                if (idx === -1) return;
                held.splice(idx, 1);
                if (!isDisposed) onRelease(entry.tabUrl, entry.bytes, entry.frameUrl);
            }, DOWNLOAD_DEDUP_HOLD_MS),
        };
        held.push(entry);
        return true;
    }

    function dispose() {
        if (isDisposed) return;
        isDisposed = true;
        for (const entry of held) clearTimeout(entry.timer);
        held.length = 0;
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
