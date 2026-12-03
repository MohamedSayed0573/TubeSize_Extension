import type { MediaEstimate, VodMediaEstimate } from "@app-types/platforms.types";
import type { GenericVideoSource } from "@app-types/types";
import { estimateGenericDash } from "@lib/dash";
import { estimateGenericHls } from "@lib/hls";
import { MediaEstimateError } from "@lib/mediaEstimateError";

const PROBE_TIMEOUT_MS = 5000;

function parsePositiveByteLength(raw: string | null | undefined): number | undefined {
    if (!raw || raw === "*") return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

async function probeWithTimeout<T>(
    url: string,
    init: RequestInit,
    read: (res: Response) => T | undefined,
): Promise<T | undefined> {
    let res: Response | undefined;
    try {
        res = await fetch(url, {
            ...init,
            credentials: "include",
            signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        });
        return read(res);
    } catch {
        return undefined;
    } finally {
        await res?.body?.cancel();
    }
}

async function probeContentLength(url: string): Promise<number | undefined> {
    const headLength = await probeWithTimeout(url, { method: "HEAD" }, (res) =>
        res.ok ? parsePositiveByteLength(res.headers.get("content-length")) : undefined,
    );
    if (headLength !== undefined) return headLength;

    return probeWithTimeout(url, { method: "GET", headers: { Range: "bytes=0-0" } }, (res) => {
        if (res.status === 206) {
            return parsePositiveByteLength(res.headers.get("content-range")?.split("/", 2)[1]);
        }
        return res.ok ? parsePositiveByteLength(res.headers.get("content-length")) : undefined;
    });
}

export type DirectVideoOptions = {
    title?: string;
};

export async function estimateDirectVideo(
    source: Extract<GenericVideoSource, { kind: "direct" }>,
    options: DirectVideoOptions = {},
): Promise<VodMediaEstimate> {
    const sizeBytes = await probeContentLength(source.url);
    if (sizeBytes === undefined) {
        throw new MediaEstimateError("no_formats", "Could not determine direct video file size");
    }

    const durationSeconds =
        source.durationSeconds !== undefined &&
        Number.isFinite(source.durationSeconds) &&
        source.durationSeconds > 0
            ? source.durationSeconds
            : 0;
    const resolution =
        source.videoHeight !== undefined &&
        Number.isFinite(source.videoHeight) &&
        source.videoHeight > 0
            ? Math.round(source.videoHeight)
            : 0;

    return {
        platform: "generic",
        contentType: "vod",
        ...(options.title ? { title: options.title } : undefined),
        durationSeconds,
        formats: [
            {
                kind: "vod",
                resolution,
                sizeBytes,
                sizePerSecondBytes: durationSeconds > 0 ? sizeBytes / durationSeconds : 0,
            },
        ],
    };
}

export function estimateGenericMedia(
    source: GenericVideoSource,
    title?: string,
): Promise<MediaEstimate> {
    switch (source.kind) {
        case "hls":
            return estimateGenericHls(source.url, {
                durationSeconds: source.durationSeconds,
                title,
            });
        case "dash":
            return estimateGenericDash(source.url, {
                durationSeconds: source.durationSeconds,
                title,
            });
        case "direct":
            return estimateDirectVideo(source, { title });
        default: {
            const exhaustive: never = source;
            return exhaustive;
        }
    }
}
