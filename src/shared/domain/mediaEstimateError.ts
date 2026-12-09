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

export type MediaEstimateErrorOptions = ErrorOptions & {
    /** HTTP status for failures classified from a response, when known. */
    status?: number;
};

export class MediaEstimateError extends Error {
    readonly code: MediaEstimateErrorCode;
    readonly status?: number;

    constructor(
        code: MediaEstimateErrorCode,
        message: string,
        options?: MediaEstimateErrorOptions,
    ) {
        super(message, options);
        this.name = "MediaEstimateError";
        this.code = code;
        if (options?.status !== undefined) this.status = options.status;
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
