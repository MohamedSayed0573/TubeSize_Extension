import { MediaEstimateError, type MediaEstimateErrorCode } from "@lib/mediaEstimateError";
import { fetchAndRetry, type FetchFailure } from "@lib/utils";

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
