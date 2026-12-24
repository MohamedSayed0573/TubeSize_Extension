import { MediaEstimateError, type MediaEstimateErrorCode } from "@shared/domain/mediaEstimateError";
import CONFIG from "@shared/utils/constants";
import { Data, Effect, Schedule } from "effect";

import { attempt, attemptPromise } from "@/entrypoints/background/media/mediaEffect";

class FetchFailure extends Data.TaggedError("FetchFailure")<{
    message: string;
    retryable: boolean;
    status?: number;
    cause?: unknown;
}> {}

type SafeParseSchema<T> = {
    safeParse(input: unknown): { success: true; data: T } | { success: false; error: unknown };
};

export interface FetchTextOptions {
    init?: Omit<RequestInit, "signal">;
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
    tryHead?: boolean;
}

const DEFAULT_MANIFEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const DEFAULT_PROBE_TIMEOUT_MS = 5000;

function toRequestFailure(cause: unknown, deadline: AbortSignal): FetchFailure {
    if (deadline.aborted) {
        return new FetchFailure({ message: "Request timed out", retryable: false, cause });
    }
    const error = cause instanceof Error ? cause : new Error(String(cause));
    if (error.name === "AbortError") {
        return new FetchFailure({ message: "Request aborted", retryable: false, cause });
    }
    return new FetchFailure({ message: error.message, retryable: true, cause });
}

function toStatusFailure(status: number): FetchFailure {
    const isClientError = status >= 400 && status < 500;
    return new FetchFailure({
        message: isClientError ? `Client Error: ${status}, won't retry` : `Server Error: ${status}`,
        retryable: !isClientError,
        status,
    });
}

const fetchOnce = Effect.fnUntraced(function* (
    url: string | URL,
    init: RequestInit,
    timeoutMs: number,
    cancelled: AbortSignal,
): Effect.fn.Return<Response, FetchFailure> {
    // Not Effect.timeout: the deadline must also cover reading the body, after this effect ends.
    const deadline = AbortSignal.timeout(timeoutMs);
    const response = yield* Effect.tryPromise({
        try: () => fetch(url, { ...init, signal: AbortSignal.any([cancelled, deadline]) }),
        catch: (cause) => toRequestFailure(cause, deadline),
    });
    if (!response.ok) return yield* toStatusFailure(response.status);
    return response;
});

function classifyFetchFailure(
    failure: FetchFailure,
    options: FetchTextOptions,
): MediaEstimateError {
    const { status } = failure;
    const toError = (code: MediaEstimateErrorCode) =>
        new MediaEstimateError(code, `${options.fetchErrorPrefix}: ${failure.message}`, {
            cause: failure,
            status,
        });

    if (status === undefined || status >= 500) return toError("network_error");
    if (status === 401 || status === 403) {
        return toError(options.forbiddenCode ?? "restricted_content");
    }
    if (status === 404 || status === 410) return toError(options.notFoundCode ?? "unavailable");
    if (status === 429) return toError("rate_limited");
    return toError("unknown");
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

function request<A>(
    url: string | URL,
    options: FetchTextOptions,
    read: (response: Response) => Promise<A>,
    defaultTimeoutMs: number = CONFIG.FETCH_HTML_TIMEOUT,
): Effect.Effect<A, MediaEstimateError> {
    return Effect.suspend(() => {
        const controller = new AbortController();
        return fetchOnce(
            url,
            options.init ?? {},
            options.timeoutMs ?? defaultTimeoutMs,
            controller.signal,
        ).pipe(
            Effect.retry({
                schedule: Schedule.exponential("1 second"),
                times: options.maxRetries ?? CONFIG.DEFAULT_MAX_RETRIES,
                while: (failure) => failure.retryable,
            }),
            Effect.mapError((failure) => classifyFetchFailure(failure, options)),
            Effect.flatMap((response) => attemptPromise(() => read(response))),
            Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
        );
    });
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

export function fetchText(
    url: string | URL,
    options: FetchTextOptions,
): Effect.Effect<string, MediaEstimateError> {
    return request(url, options, (response) => readResponseText(response, options.readErrorPrefix));
}

function parseJson<T>(text: string, schema: SafeParseSchema<T>, messagePrefix: string): T {
    let raw: unknown;
    try {
        raw = JSON.parse(text) as unknown;
    } catch (err) {
        throw new MediaEstimateError("unknown", `${messagePrefix}: invalid JSON`, { cause: err });
    }

    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        throw new MediaEstimateError("unknown", `${messagePrefix}: unexpected response shape`, {
            cause: parsed.error,
        });
    }
    return parsed.data;
}

export function fetchJson<T>(
    url: string | URL,
    schema: SafeParseSchema<T>,
    options: FetchTextOptions,
): Effect.Effect<T, MediaEstimateError> {
    return fetchText(url, options).pipe(
        Effect.flatMap((text) => attempt(() => parseJson(text, schema, options.readErrorPrefix))),
    );
}

export function fetchBoundedText(
    url: string | URL,
    options: FetchBoundedTextOptions,
): Effect.Effect<{ text: string; url: string }, MediaEstimateError> {
    return request(
        url,
        options,
        async (response) => ({
            text: await readBoundedResponseText(
                response,
                options.maxBytes ?? DEFAULT_MAX_MANIFEST_BYTES,
                options.readErrorPrefix,
                options.tooLargeCode,
            ),
            url: response.url || url.toString(),
        }),
        DEFAULT_MANIFEST_TIMEOUT_MS,
    );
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

function executeSizeProbe(
    url: string | URL,
    init: RequestInit,
    timeoutMs: number,
    read: (res: Response) => number | undefined,
): Effect.Effect<number | undefined> {
    return Effect.tryPromise(async (cancelled) => {
        const res = await fetch(url, {
            ...init,
            signal: AbortSignal.any([cancelled, AbortSignal.timeout(timeoutMs)]),
        });
        await res.body?.cancel().catch(() => undefined);
        return read(res);
    }).pipe(Effect.orElseSucceed(() => undefined));
}

export const probeContentLength = Effect.fnUntraced(function* (
    url: string | URL,
    options: ProbeContentLengthOptions = {},
): Effect.fn.Return<number | undefined> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    const baseInit: RequestInit =
        options.credentials !== undefined ? { credentials: options.credentials } : {};

    if (options.tryHead) {
        const headLength = yield* executeSizeProbe(
            url,
            { ...baseInit, method: "HEAD" },
            timeoutMs,
            (res) =>
                res.ok ? parsePositiveByteLength(res.headers.get("content-length")) : undefined,
        );
        if (headLength !== undefined) return headLength;
    }

    return yield* executeSizeProbe(
        url,
        {
            ...baseInit,
            method: "GET",
            headers: { Range: "bytes=0-0" },
        },
        timeoutMs,
        readRangeOrContentLength,
    );
});
