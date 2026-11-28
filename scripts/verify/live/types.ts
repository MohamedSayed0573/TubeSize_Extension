import type { Page, Worker } from "playwright-core";

import type { RuntimeIssue } from "../browser";

export type LiveCheckStatus = "passed" | "failed" | "inconclusive";

export type LiveCheckName = "embed-youtube" | "generic-hls" | "generic-dash" | "generic-direct";

export type LiveCheckKind = "platform-embed" | "hls" | "dash" | "direct" | "custom";

export interface LiveCheckResult {
    name: string;
    kind: LiveCheckKind;
    url: string;
    status: LiveCheckStatus;
    durationMs: number;
    detail: string;
    error?: string;
    issues: RuntimeIssue[];
}

export interface LiveReport {
    status: LiveCheckStatus;
    extId: string;
    totalDurationMs: number;
    checks: LiveCheckResult[];
    issues: RuntimeIssue[];
}

export interface LiveCheckContext {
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
    run: (ctx: LiveCheckContext) => Promise<{ detail: string }>;
}

export class InconclusiveError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "InconclusiveError";
    }
}

export const NETWORK_INCONCLUSIVE_RE =
    /ERR_NAME_NOT_RESOLVED|ERR_INTERNET_DISCONNECTED|ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET|ERR_CONNECTION_TIMED_OUT|ERR_TIMED_OUT|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE|NS_ERROR_UNKNOWN_HOST|Timeout \d+ms exceeded/i;
