import type { Origin } from "@app-types/types";
import { toOrigin } from "@shared/domain/domain";

import {
    type DownloadCheckpoint,
    type DownloadCommitBatch,
    MAX_SAFE_BYTES,
    addSafeBytes,
} from "@/db";

import { isExtensionUrl } from "./ingestion";

export const DOWNLOAD_DEDUP_FINISHED_TTL_MS = 2_000;

const CONTENT_DISPOSITION_HEADER = "content-disposition";
const ATTACHMENT_DISPOSITION_RE = /^\s*attachment(?:\s*;|\s*$)/i;

export type DownloadWebRequestCandidate = Pick<
    chrome.webRequest.OnCompletedDetails,
    "url" | "type"
>;

type DownloadOriginSource = Pick<chrome.downloads.DownloadItem, "url" | "referrer"> & {
    finalUrl?: string;
};

export type ReconciledDownloadUpdate =
    | { kind: "remove"; id: number }
    | {
          kind: "update";
          id: number;
          checkpoint?: DownloadCheckpoint;
          polling: boolean;
          urlAction: "track" | "finish";
          urls: string[];
      };

export interface ReconcileDownloadsInput {
    items: ReadonlyArray<chrome.downloads.DownloadItem>;
    removedIds: ReadonlyArray<number>;
    checkpoints: ReadonlyMap<number, DownloadCheckpoint>;
    pendingCreateIds: ReadonlySet<number>;
    /** Downloads whose bytes since the last checkpoint predate a clear or import. */
    unchargedIds: ReadonlySet<number>;
    trackingEnabled: boolean;
    baselineIfNew: "zero" | "received";
}

export interface ReconcileDownloadsResult {
    batch: DownloadCommitBatch;
    updates: ReconciledDownloadUpdate[];
}

export interface DownloadDedupIndex {
    addUrls(id: number, urls: ReadonlyArray<string | undefined>): void;
    markFinished(id: number, urls?: ReadonlyArray<string | undefined>): void;
    remove(id: number): void;
    matchRequest(details: DownloadWebRequestCandidate): boolean;
    hasUrls(id: number): boolean;
    clear(): void;
}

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

function computeDelta(received: number, prior: number): number {
    return received < prior ? received : received - prior;
}

function isCandidateType(type: DownloadWebRequestCandidate["type"]): boolean {
    return type === "main_frame" || type === "sub_frame" || type === "other";
}

export function resolveDownloadOrigin(item: DownloadOriginSource): Origin | undefined {
    const targetOrigin = toWebOrigin(item.finalUrl) ?? toWebOrigin(item.url);
    if (!targetOrigin || isExtensionUrl(item.referrer)) return undefined;
    return toWebOrigin(item.referrer) ?? targetOrigin;
}

export function collectDownloadUrls(urls: ReadonlyArray<string | undefined>): string[] {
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

export function getMatchingCheckpoint(
    stored: DownloadCheckpoint | undefined,
    startTime: string | undefined,
): DownloadCheckpoint | undefined {
    if (!stored) return undefined;
    if (stored.startTime && startTime && stored.startTime !== startTime) {
        return undefined;
    }
    return stored;
}

export function reconcileDownloads(input: ReconcileDownloadsInput): ReconcileDownloadsResult {
    const batch: DownloadCommitBatch = { usage: {}, upserts: [], deletes: [] };
    const updates: ReconciledDownloadUpdate[] = [];

    for (const item of input.items) {
        const origin = resolveDownloadOrigin(item);
        const stored = input.checkpoints.get(item.id);
        const existing = getMatchingCheckpoint(stored, item.startTime);
        const urls = collectDownloadUrls([item.finalUrl, item.url]);

        if (!origin) {
            if (stored) batch.deletes.push(item.id);
            updates.push({ kind: "remove", id: item.id });
            continue;
        }

        const received = sanitizeBytes(item.bytesReceived);
        const prior = existing
            ? existing.bytesReceived
            : input.baselineIfNew === "zero" || input.pendingCreateIds.has(item.id)
              ? 0
              : received;
        const delta = computeDelta(received, prior);
        if (delta > 0 && input.trackingEnabled && !input.unchargedIds.has(item.id)) {
            batch.usage[origin] = addSafeBytes(batch.usage[origin] ?? 0, delta);
        }

        const shouldPoll = item.state === "in_progress" && !item.paused;
        const shouldKeepCheckpoint =
            item.state === "in_progress" || (item.state === "interrupted" && item.canResume);

        let nextCheckpoint: DownloadCheckpoint | undefined;
        if (shouldKeepCheckpoint) {
            const checkpoint: DownloadCheckpoint = {
                id: item.id,
                startTime: item.startTime ?? existing?.startTime ?? "",
                bytesReceived: received,
            };
            if (
                !existing ||
                existing.bytesReceived !== checkpoint.bytesReceived ||
                existing.startTime !== checkpoint.startTime
            ) {
                batch.upserts.push(checkpoint);
            }
            nextCheckpoint = checkpoint;
        } else if (stored) {
            batch.deletes.push(item.id);
        }

        updates.push({
            kind: "update",
            id: item.id,
            checkpoint: nextCheckpoint,
            polling: shouldPoll,
            urlAction: item.state === "in_progress" ? "track" : "finish",
            urls,
        });
    }

    for (const id of input.removedIds) {
        if (input.checkpoints.has(id)) batch.deletes.push(id);
        updates.push({ kind: "remove", id });
    }

    return { batch, updates };
}

export function createDownloadDedupIndex(
    options: { ttlMs?: number; now?: () => number } = {},
): DownloadDedupIndex {
    const ttlMs = options.ttlMs ?? DOWNLOAD_DEDUP_FINISHED_TTL_MS;
    const now = options.now ?? Date.now;

    const activeById = new Map<number, { urls: Set<string>; matchedWebRequest: boolean }>();
    const recentlyFinished = new Map<string, number>();

    function pruneFinished(currentTime: number) {
        for (const [url, expiresAt] of recentlyFinished) {
            if (expiresAt <= currentTime) recentlyFinished.delete(url);
        }
    }

    return {
        addUrls(id, urls) {
            const cleanUrls = collectDownloadUrls(urls);
            if (cleanUrls.length === 0) return;
            let entry = activeById.get(id);
            if (!entry) {
                entry = { urls: new Set<string>(), matchedWebRequest: false };
                activeById.set(id, entry);
            }
            for (const url of cleanUrls) entry.urls.add(url);
        },
        markFinished(id, urls = []) {
            const entry = activeById.get(id);
            const existingUrls = entry ? [...entry.urls] : [];
            const alreadyMatched = entry?.matchedWebRequest ?? false;
            activeById.delete(id);
            if (alreadyMatched) return;

            const allUrls = collectDownloadUrls([...existingUrls, ...urls]);
            if (allUrls.length === 0) return;

            const currentTime = now();
            pruneFinished(currentTime);
            const expiresAt = currentTime + ttlMs;
            for (const url of allUrls) {
                recentlyFinished.set(url, expiresAt);
            }
        },
        remove(id) {
            activeById.delete(id);
        },
        matchRequest(details) {
            if (!isCandidateType(details.type)) return false;

            for (const entry of activeById.values()) {
                if (entry.urls.has(details.url)) {
                    entry.matchedWebRequest = true;
                    return true;
                }
            }

            pruneFinished(now());
            return recentlyFinished.delete(details.url);
        },
        hasUrls(id) {
            return (activeById.get(id)?.urls.size ?? 0) > 0;
        },
        clear() {
            activeById.clear();
            recentlyFinished.clear();
        },
    };
}
