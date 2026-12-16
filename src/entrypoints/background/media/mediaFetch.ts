import { MediaEstimateError, type MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";

import { type Mp4HeaderInfo, parseMp4Header } from "./mp4Header";

type FetchFailureKind = "http" | "aborted" | "timeout" | "network";

type FetchFailure = {
    success: false;
    error: Error;
    kind: FetchFailureKind;
    status?: number;
};

type FetchResponse = { success: true; response: Response } | FetchFailure;

type FetchAndRetryOptions = RequestInit & {
    timeoutMs?: number;
};

type SafeParseSchema<T> = {
    safeParse(input: unknown): { success: true; data: T } | { success: false; error: unknown };
};

export interface FetchTextOptions {
    init?: RequestInit;
    maxRetries?: number;
    timeoutMs?: number;
    fetchErrorPrefix: string;
    readErrorPrefix: string;
    notFoundCode?: MediaEstimateErrorCode;
    forbiddenCode?: MediaEstimateErrorCode;
}

export interface FetchBoundedTextOptions extends FetchTextOptions {
    maxBytes?: number;
    tooLargeCode?: MediaEstimateErrorCode;
}

export interface ProbeContentLengthOptions {
    timeoutMs?: number;
    credentials?: RequestCredentials;
}

export type MediaHeaderProbe = Mp4HeaderInfo & {
    totalBytes?: number;
};

const DEFAULT_MANIFEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 5000;
const HEADER_PROBE_BYTES = 4096;

function getErrorName(value: unknown): string | undefined {
    if (value instanceof Error) return value.name;
    if (typeof value === "object" && value !== null && "name" in value) {
        return typeof value.name === "string" ? value.name : undefined;
    }
    return undefined;
}

function delay(ms: number, signal?: AbortSignal | null): Promise<boolean> {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve) => {
        const onAbort = () => {
            clearTimeout(timer);
            resolve(false);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve(true);
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

async function fetchAndRetry(
    url: string | URL,
    options: FetchAndRetryOptions = {},
    maxRetries: number = CONFIG.DEFAULT_MAX_RETRIES,
): Promise<FetchResponse> {
    let lastError: Error | undefined;
    let lastKind: FetchFailureKind = "network";
    let lastStatus: number | undefined;
    const { timeoutMs = CONFIG.FETCH_HTML_TIMEOUT, ...fetchInit } = options;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const attemptSignal =
            fetchInit.signal != null
                ? AbortSignal.any([fetchInit.signal, timeoutSignal])
                : timeoutSignal;
        const requestOptions: RequestInit = { ...fetchInit, signal: attemptSignal };

        try {
            // eslint-disable-next-line no-await-in-loop -- retry attempts must run sequentially
            const response = await fetch(url, requestOptions);
            if (response.ok) return { success: true, response };

            if (response.status >= 400 && response.status < 500) {
                return {
                    success: false,
                    kind: "http",
                    status: response.status,
                    error: new Error(`Client Error: ${response.status}, won't retry`),
                };
            }

            lastKind = "http";
            lastStatus = response.status;
            lastError = new Error(`Server Error: ${response.status}`);
        } catch (err) {
            const error = err instanceof Error ? err : new Error(String(err));
            const reasonName = getErrorName(attemptSignal.reason);
            const isTimeout =
                error.name === "TimeoutError" ||
                reasonName === "TimeoutError" ||
                timeoutSignal.aborted;
            const isAborted = isTimeout || attemptSignal.aborted || error.name === "AbortError";

            if (isAborted) {
                return {
                    success: false,
                    kind: isTimeout ? "timeout" : "aborted",
                    error: new Error(isTimeout ? "Request timed out" : "Request aborted"),
                };
            }

            lastKind = "network";
            lastStatus = undefined;
            lastError = error;
        }

        if (maxRetries > attempt) {
            // eslint-disable-next-line no-await-in-loop -- exponential backoff between sequential retries
            const waited = await delay(Math.pow(2, attempt) * 1000, fetchInit.signal);
            if (!waited) {
                return {
                    success: false,
                    kind: "aborted",
                    error: new Error("Request aborted"),
                };
            }
        }
    }

    return {
        success: false,
        kind: lastKind,
        ...(lastStatus !== undefined && { status: lastStatus }),
        error: lastError ?? new Error("Unknown error"),
    };
}

function classifyFetchFailure(
    failure: FetchFailure,
    message: string,
    overrides?: {
        notFoundCode?: MediaEstimateErrorCode;
        forbiddenCode?: MediaEstimateErrorCode;
    },
): MediaEstimateError {
    if (failure.kind === "network" || failure.kind === "timeout" || failure.kind === "aborted") {
        return new MediaEstimateError("network_error", message, { cause: failure.error });
    }

    const { status } = failure;
    const details = { cause: failure.error, status };
    if (status === 401 || status === 403) {
        return new MediaEstimateError(
            overrides?.forbiddenCode ?? "restricted_content",
            message,
            details,
        );
    }
    if (status === 404 || status === 410) {
        return new MediaEstimateError(overrides?.notFoundCode ?? "unavailable", message, details);
    }
    if (status === 429) {
        return new MediaEstimateError("rate_limited", message, details);
    }
    if (status !== undefined && status >= 500) {
        return new MediaEstimateError("network_error", message, details);
    }

    return new MediaEstimateError("unknown", message, details);
}

async function readResponseText(response: Response, messagePrefix: string): Promise<string> {
    try {
        return await response.text();
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new MediaEstimateError("network_error", `${messagePrefix}: ${detail}`, {
            cause: err,
        });
    }
}

async function executeFetch(
    url: string | URL,
    options: FetchTextOptions,
    defaultTimeoutMs?: number,
): Promise<Response> {
    const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
    const res = await fetchAndRetry(
        url,
        {
            ...options.init,
            ...(timeoutMs !== undefined && { timeoutMs }),
        },
        options.maxRetries,
    );
    if (!res.success) {
        throw classifyFetchFailure(res, `${options.fetchErrorPrefix}: ${res.error.message}`, {
            notFoundCode: options.notFoundCode,
            forbiddenCode: options.forbiddenCode,
        });
    }
    return res.response;
}

async function readBoundedResponseText(
    response: Response,
    maxBytes: number,
    messagePrefix: string,
    tooLargeCode: MediaEstimateErrorCode = "no_formats",
): Promise<string> {
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader) {
        const declaredBytes = Number(contentLengthHeader);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
            await response.body?.cancel().catch(() => undefined);
            throw new MediaEstimateError(
                tooLargeCode,
                `${messagePrefix}: response exceeds ${maxBytes} bytes`,
            );
        }
    }

    if (!response.body) {
        const text = await readResponseText(response, messagePrefix);
        if (new TextEncoder().encode(text).byteLength > maxBytes) {
            throw new MediaEstimateError(
                tooLargeCode,
                `${messagePrefix}: response exceeds ${maxBytes} bytes`,
            );
        }
        return text;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    const chunks: string[] = [];
    let totalBytes = 0;

    try {
        let exceeded = false;
        for (;;) {
            // eslint-disable-next-line no-await-in-loop -- stream chunks must be read sequentially
            const { done, value } = await reader.read();
            if (done) break;
            totalBytes += value.byteLength;
            if (totalBytes > maxBytes) {
                exceeded = true;
                break;
            }
            chunks.push(decoder.decode(value, { stream: true }));
        }
        if (exceeded) {
            await reader.cancel().catch(() => undefined);
            throw new MediaEstimateError(
                tooLargeCode,
                `${messagePrefix}: response exceeds ${maxBytes} bytes`,
            );
        }
        const tail = decoder.decode();
        if (tail) chunks.push(tail);
        return chunks.join("");
    } catch (err) {
        if (err instanceof MediaEstimateError) throw err;
        const detail = err instanceof Error ? err.message : String(err);
        throw new MediaEstimateError("network_error", `${messagePrefix}: ${detail}`, {
            cause: err,
        });
    } finally {
        reader.releaseLock();
    }
}

export async function fetchText(url: string | URL, options: FetchTextOptions): Promise<string> {
    const response = await executeFetch(url, options);
    return readResponseText(response, options.readErrorPrefix);
}

export async function fetchJson<T>(
    url: string | URL,
    schema: SafeParseSchema<T>,
    options: FetchTextOptions,
): Promise<T> {
    const text = await fetchText(url, options);
    let raw: unknown;
    try {
        raw = JSON.parse(text) as unknown;
    } catch (err) {
        throw new MediaEstimateError("unknown", `${options.readErrorPrefix}: invalid JSON`, {
            cause: err,
        });
    }

    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        throw new MediaEstimateError(
            "unknown",
            `${options.readErrorPrefix}: unexpected response shape`,
            { cause: parsed.error },
        );
    }
    return parsed.data;
}

export async function fetchBoundedText(
    url: string | URL,
    options: FetchBoundedTextOptions,
): Promise<{ text: string; url: string }> {
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
    const response = await executeFetch(url, options, DEFAULT_MANIFEST_TIMEOUT_MS);
    const text = await readBoundedResponseText(
        response,
        maxBytes,
        options.readErrorPrefix,
        options.tooLargeCode,
    );
    return { text, url: response.url || url.toString() };
}

function parsePositiveByteLength(raw: string | null | undefined): number | undefined {
    if (!raw || raw === "*") return undefined;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
}

function readRangeOrContentLength(res: Response): number | undefined {
    if (res.status === 206) {
        return parsePositiveByteLength(res.headers.get("content-range")?.split("/", 2)[1]);
    }
    return res.ok ? parsePositiveByteLength(res.headers.get("content-length")) : undefined;
}

async function readPrefixBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
    if (!res.body) {
        const buffer = await res.arrayBuffer();
        return new Uint8Array(buffer, 0, Math.min(buffer.byteLength, maxBytes));
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let collected = 0;
    try {
        while (collected < maxBytes) {
            // eslint-disable-next-line no-await-in-loop -- stream prefix chunks sequentially
            const { done, value } = await reader.read();
            if (done) break;
            const remaining = maxBytes - collected;
            chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
            collected += Math.min(value.byteLength, remaining);
        }
    } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
    const prefix = new Uint8Array(collected);
    let offset = 0;
    for (const chunk of chunks) {
        prefix.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return prefix;
}

type RangeProbe = {
    totalBytes?: number;
    prefix: Uint8Array;
};

type RangeProbeOptions = ProbeContentLengthOptions & {
    readPrefix?: boolean;
};

// Shared implementation for byte-range probes. Requests the first `byteCount` bytes,
// resolves total size from Content-Range/Content-Length, optionally reads at most
// `byteCount` body bytes, then cancels the stream. Returns undefined on network/HTTP failure.
async function probeRange(
    url: string | URL,
    byteCount: number,
    options: RangeProbeOptions = {},
): Promise<RangeProbe | undefined> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const baseInit: RequestInit =
        options.credentials !== undefined ? { credentials: options.credentials } : {};

    let res: Response | undefined;
    try {
        res = await fetch(url, {
            ...baseInit,
            method: "GET",
            headers: { Range: `bytes=0-${byteCount - 1}` },
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) return undefined;
        const totalBytes = readRangeOrContentLength(res);
        const prefix =
            options.readPrefix === false ? new Uint8Array() : await readPrefixBytes(res, byteCount);
        return {
            ...(totalBytes !== undefined ? { totalBytes } : undefined),
            prefix,
        };
    } catch {
        return undefined;
    } finally {
        await res?.body?.cancel().catch(() => undefined);
    }
}

export async function probeContentLength(
    url: string | URL,
    options: ProbeContentLengthOptions = {},
): Promise<number | undefined> {
    return (await probeRange(url, 1, { ...options, readPrefix: false }))?.totalBytes;
}

// Fetches at most the first 4 KB of a progressive media URL to read its total byte size
// (Content-Range/Content-Length) and ISO BMFF init metadata (track role, duration, dimensions).
// Returns undefined on network/HTTP failure so callers can retry later.
export async function probeMediaHeader(
    url: string | URL,
    options: ProbeContentLengthOptions = {},
): Promise<MediaHeaderProbe | undefined> {
    const probe = await probeRange(url, HEADER_PROBE_BYTES, options);
    if (!probe) return undefined;
    const header = parseMp4Header(probe.prefix);
    return {
        ...header,
        ...(probe.totalBytes !== undefined ? { totalBytes: probe.totalBytes } : undefined),
    };
}
