import { fetchAndRetry, type FetchFailure, type FetchLike } from "@lib/utils";

import type { MessageKey } from "@/i18n/t";

const MEDIA_ESTIMATE_ERROR_CODES = [
    "stream_offline",
    "sign_in_required",
    "members_only",
    "geo_blocked",
    "restricted_content",
    "unavailable",
    "rate_limited",
    "network_error",
    "no_formats",
    "unsupported_url",
    "unknown",
] as const;

export type MediaEstimateErrorCode = (typeof MEDIA_ESTIMATE_ERROR_CODES)[number];

export const MEDIA_ESTIMATE_ERROR_TITLE_KEYS: Readonly<Record<MediaEstimateErrorCode, MessageKey>> =
    {
        stream_offline: "popup_error_streamOffline_title",
        sign_in_required: "popup_error_signInRequired_title",
        members_only: "popup_error_membersOnly_title",
        geo_blocked: "popup_error_geoBlocked_title",
        restricted_content: "popup_error_restrictedContent_title",
        unavailable: "popup_error_unavailable_title",
        rate_limited: "popup_error_rateLimited_title",
        network_error: "popup_error_networkError_title",
        no_formats: "popup_error_noFormats_title",
        unsupported_url: "popup_error_unsupportedUrl_title",
        unknown: "popup_error_unknown_title",
    };

export const HOVER_PREVIEW_VISIBLE_ERROR_CODES: ReadonlySet<MediaEstimateErrorCode> = new Set([
    "members_only",
    "sign_in_required",
    "geo_blocked",
    "restricted_content",
    "unavailable",
    "stream_offline",
]);

const ERROR_CODE_SET: ReadonlySet<string> = new Set(MEDIA_ESTIMATE_ERROR_CODES);

export function isMediaEstimateErrorCode(value: unknown): value is MediaEstimateErrorCode {
    return typeof value === "string" && ERROR_CODE_SET.has(value);
}

export class MediaEstimateError extends Error {
    readonly code: MediaEstimateErrorCode;

    constructor(code: MediaEstimateErrorCode, message: string, options?: ErrorOptions) {
        super(message, options);
        this.name = "MediaEstimateError";
        this.code = code;
    }
}

export function isMediaEstimateError(err: unknown): err is MediaEstimateError {
    return err instanceof MediaEstimateError;
}

export function isExpectedMediaEstimateError(err: unknown): boolean {
    return isMediaEstimateError(err) && err.code !== "unknown";
}

export function getMediaEstimateErrorCode(err: unknown): MediaEstimateErrorCode {
    return isMediaEstimateError(err) ? err.code : "unknown";
}

export function classifyFetchFailure(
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
    if (status === 401 || status === 403) {
        return new MediaEstimateError(overrides?.forbiddenCode ?? "restricted_content", message, {
            cause: failure.error,
        });
    }
    if (status === 404 || status === 410) {
        return new MediaEstimateError(overrides?.notFoundCode ?? "unavailable", message, {
            cause: failure.error,
        });
    }
    if (status === 429) {
        return new MediaEstimateError("rate_limited", message, { cause: failure.error });
    }
    if (status !== undefined && status >= 500) {
        return new MediaEstimateError("network_error", message, { cause: failure.error });
    }

    return new MediaEstimateError("unknown", message, { cause: failure.error });
}

export async function readResponseText(response: Response, messagePrefix: string): Promise<string> {
    try {
        return await response.text();
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new MediaEstimateError("network_error", `${messagePrefix}: ${detail}`, {
            cause: err,
        });
    }
}

export async function readResponseJson(
    response: Response,
    messagePrefix: string,
): Promise<unknown> {
    const text = await readResponseText(response, messagePrefix);
    return JSON.parse(text) as unknown;
}

const DEFAULT_MANIFEST_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_MANIFEST_BYTES = 2 * 1024 * 1024;

export interface FetchBoundedTextOptions {
    fetch?: FetchLike;
    sleep?: (ms: number) => Promise<void>;
    init?: RequestInit;
    maxRetries?: number;
    timeoutMs?: number;
    maxBytes?: number;
    fetchErrorPrefix: string;
    readErrorPrefix: string;
    notFoundCode?: MediaEstimateErrorCode;
    forbiddenCode?: MediaEstimateErrorCode;
}

async function readBoundedResponseText(
    response: Response,
    maxBytes: number,
    messagePrefix: string,
): Promise<string> {
    const contentLengthHeader = response.headers.get("content-length");
    if (contentLengthHeader) {
        const declaredBytes = Number(contentLengthHeader);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
            await response.body?.cancel();
            throw new MediaEstimateError(
                "no_formats",
                `${messagePrefix}: response exceeds ${maxBytes} bytes`,
            );
        }
    }

    const text = await readResponseText(response, messagePrefix);
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
        throw new MediaEstimateError(
            "no_formats",
            `${messagePrefix}: response exceeds ${maxBytes} bytes`,
        );
    }
    return text;
}

export async function fetchBoundedText(
    url: string | URL,
    options: FetchBoundedTextOptions,
): Promise<{ text: string; url: string }> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_MANIFEST_TIMEOUT_MS;
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_MANIFEST_BYTES;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
        controller.abort(new DOMException("Request timed out", "TimeoutError"));
    }, timeoutMs);

    try {
        const res = await fetchAndRetry(
            url,
            { ...options.init, signal: controller.signal },
            options.maxRetries,
            options.sleep,
            options.fetch,
        );
        if (!res.success) {
            throw classifyFetchFailure(res, `${options.fetchErrorPrefix}: ${res.error.message}`, {
                notFoundCode: options.notFoundCode,
                forbiddenCode: options.forbiddenCode,
            });
        }
        const text = await readBoundedResponseText(res.response, maxBytes, options.readErrorPrefix);
        return { text, url: res.response.url || url.toString() };
    } finally {
        clearTimeout(timeout);
    }
}
