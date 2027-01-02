import type { PageDownload } from "@app-types/types";

export interface UsageMeter {
    live(): boolean;
    /** Counts bytes the page received. */
    add(bytes: number): void;
    /** Counts bytes the page sent. */
    addUpload(bytes: number): void;
    /** Reports a download that stopped early, which counts only if the browser says so too. */
    addCancelled(download: PageDownload): void;
    base(): string | undefined;
}

export function positiveNumber(value: unknown): number {
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

export function hasPositiveContentLength(value: string | null | undefined): boolean {
    if (!value) return false;
    const bytes = Number(value);
    return Number.isFinite(bytes) && bytes > 0;
}

export function matchUrlProtocol(
    primary: string | undefined,
    input: unknown,
    baseUrl: string | undefined,
    pattern: RegExp,
): boolean {
    let raw = primary;
    if (!raw && typeof input === "string") {
        raw = input;
    } else if (!raw && typeof input === "object" && input !== null) {
        try {
            const candidate: unknown =
                "url" in input ? input.url : "href" in input ? input.href : undefined;
            if (typeof candidate === "string") raw = candidate;
        } catch {
            // A getter on the page's object threw. The page must only see the browser's own errors.
            return false;
        }
    }
    if (!raw) return false;
    try {
        return pattern.test(new URL(raw, baseUrl || undefined).protocol);
    } catch {
        try {
            return pattern.test(new URL(raw).protocol);
        } catch {
            return false;
        }
    }
}

export function isCountableRequestUrl(
    responseUrl: string | undefined,
    requestInput: unknown,
    baseUrl?: string,
): boolean {
    return matchUrlProtocol(responseUrl, requestInput, baseUrl, /^https?:$/);
}

export function readBinaryBytes(data: unknown): number | undefined {
    if (ArrayBuffer.isView(data)) return data.byteLength;
    if (typeof data !== "object" || data === null) return undefined;
    if (typeof Blob !== "undefined" && data instanceof Blob) return data.size;
    const tag = Object.prototype.toString.call(data);
    const prop =
        tag === "[object ArrayBuffer]" || tag === "[object SharedArrayBuffer]"
            ? "byteLength"
            : tag === "[object Blob]" || tag === "[object File]"
              ? "size"
              : "";
    const n: unknown = prop ? Reflect.get(data, prop) : undefined;
    return typeof n === "number" ? n : undefined;
}
