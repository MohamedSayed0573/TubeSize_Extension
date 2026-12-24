import type { BrowserContext, Page, Worker } from "@playwright/test";

import type { RuntimeIssue } from "../browser";

export type LiveCheckStatus = "passed" | "failed" | "inconclusive";

export type LiveCheckName =
    | "youtube-vod"
    | "youtube-live"
    | "youtube-quality-menu"
    | "youtube-playlist"
    | "youtube-hover"
    | "generic-hls"
    | "generic-dash"
    | "generic-direct"
    | "usage-webrtc";

export type LiveCheckKind =
    | "platform-vod"
    | "platform-live"
    | "hls"
    | "dash"
    | "direct"
    | "webrtc"
    | "page-ui"
    | "custom";

export interface LiveCheckResult {
    name: string;
    kind: LiveCheckKind;
    url: string;
    status: LiveCheckStatus;
    durationMs: number;
    /** Bytes the browser downloaded while the check ran. */
    dataBytes: number;
    detail: string;
    error?: string;
    issues: RuntimeIssue[];
}

export interface LiveReport {
    status: LiveCheckStatus;
    extId: string;
    totalDurationMs: number;
    totalDataBytes: number;
    checks: LiveCheckResult[];
    issues: RuntimeIssue[];
}

export interface LiveCheckContext {
    context: BrowserContext;
    page: Page;
    serviceWorker: Worker;
    extId: string;
    timeoutMs: number;
    navigate: (url: string) => Promise<void>;
    withToolbarPopup: <T>(fn: (popupPage: Page) => Promise<T>) => Promise<T>;
}

export interface LiveCheck {
    name: string;
    kind: LiveCheckKind;
    url: string;
    extraArgs?: readonly string[];
    run: (ctx: LiveCheckContext) => Promise<{ detail: string; url?: string }>;
}

export class InconclusiveError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InconclusiveError";
    }
}

/** The page loaded, but the site asked for a bot check or sign-in. */
export class BotGateError extends InconclusiveError {
    constructor(message: string) {
        super(message);
        this.name = "BotGateError";
    }
}

export const NETWORK_INCONCLUSIVE_RE =
    /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|NS_ERROR_UNKNOWN_HOST|Timeout \d+ms exceeded/i;
