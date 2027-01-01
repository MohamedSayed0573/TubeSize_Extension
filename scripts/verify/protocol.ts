import { z } from "zod";

import type { RuntimeIssue } from "./browser";

export const SeedModeSchema = z.enum(["empty", "full", "heavy"]);
export const LangSchema = z.enum(["en", "ar"]);
export const BrowserTargetSchema = z
    .enum(["chrome", "chromium", "firefox"])
    .transform((value): "chrome" | "firefox" => (value === "chromium" ? "chrome" : value));

export type BrowserTarget = z.output<typeof BrowserTargetSchema>;

export const SessionStateSchema = z.object({
    port: z.number().int().positive(),
    pid: z.number().int().positive(),
    extId: z.string().min(1),
    profileDir: z.string().min(1),
});
export type SessionState = z.infer<typeof SessionStateSchema>;

export const LocatorQuerySchema = z.object({
    role: z.string().min(1).optional(),
    name: z.string().optional(),
    label: z.string().min(1).optional(),
    text: z.string().min(1).optional(),
    selector: z.string().min(1).optional(),
    frame: z.string().min(1).optional(),
    exact: z.boolean().default(false),
    nth: z.number().int().nonnegative().default(0),
});
export type LocatorQuery = z.infer<typeof LocatorQuerySchema>;

export const GotoRequestSchema = z.object({
    target: z.string().min(1),
});

export const PopupRequestSchema = z.object({
    action: z.enum(["open", "close"]).default("open"),
});

export const SnapshotRequestSchema = z.object({
    selector: z.string().min(1).optional(),
    frame: z.string().min(1).optional(),
});

export const MediaActionSchema = z.enum(["play", "pause", "mute", "unmute", "seek"]);

export const MediaRequestSchema = z
    .object({
        action: MediaActionSchema,
        frame: z.string().min(1).optional(),
        nth: z.number().int().nonnegative().default(0),
        time: z.number().finite().nonnegative().optional(),
        muted: z.boolean().default(false),
    })
    .superRefine((data, ctx) => {
        if (data.action === "seek" && data.time === undefined) {
            ctx.addIssue({
                code: "custom",
                path: ["time"],
                message: "Action 'seek' requires --time <seconds>.",
            });
        }
    });
export type MediaRequest = z.infer<typeof MediaRequestSchema>;

export const NetworkRequestSchema = z.object({
    filter: z.string().min(1).optional(),
    type: z.string().min(1).optional(),
    includeBlobs: z.boolean().default(false),
    manifests: z.boolean().default(false),
    clear: z.boolean().default(false),
    limit: z.number().int().positive().max(2000).default(50),
});
export type NetworkRequest = z.infer<typeof NetworkRequestSchema>;

export const FillRequestSchema = LocatorQuerySchema.extend({
    value: z.string().default(""),
});

export const PressRequestSchema = z.object({
    key: z.string().min(1),
    repeat: z.number().int().positive().default(1),
});

export const WaitRequestSchema = LocatorQuerySchema.extend({
    ms: z.number().nonnegative().optional(),
    gone: z.boolean().default(false),
    timeoutMs: z.number().int().positive().default(10_000),
});

export const UploadRequestSchema = LocatorQuerySchema.extend({
    file: z.string().min(1),
});

export const DownloadRequestSchema = LocatorQuerySchema.extend({
    path: z.string().min(1).optional(),
    outDir: z.string().min(1).default("."),
});

export const ScreenshotRequestSchema = LocatorQuerySchema.extend({
    path: z.string().min(1),
    fullPage: z.boolean().default(false),
}).superRefine((data, ctx) => {
    const hasTarget = Boolean(
        data.selector || data.role || data.label || data.text || data.frame !== undefined,
    );
    if (data.fullPage && hasTarget) {
        ctx.addIssue({
            code: "custom",
            path: ["fullPage"],
            message:
                "Cannot combine --full-page with a locator or --frame target. Use either --full-page or an element/--frame locator.",
        });
    }
});

export const SeedRequestSchema = z.object({
    mode: SeedModeSchema.default("full"),
    lang: LangSchema.optional(),
});

export const PerfPopupRequestSchema = z.object({
    target: z.string().min(1).default("fixture:youtube-vod"),
    runs: z.number().int().positive().max(50).default(5),
    cached: z.boolean().default(false),
});

export const PerfDashboardRequestSchema = z.object({
    target: z.string().min(1).default("daily"),
    runs: z.number().int().positive().max(50).default(5),
    seed: SeedModeSchema.optional(),
});

const RuntimeIssueSchema = z.object({
    source: z.enum(["page", "network", "service-worker"]),
    level: z.enum(["error", "exception"]),
    message: z.string(),
}) satisfies z.ZodType<RuntimeIssue>;

const VerifyPageSummarySchema = z.object({
    url: z.string().optional(),
    dir: z.string().optional(),
    heading: z.string().nullable().optional(),
    hasErrorBoundary: z.boolean().optional(),
});

const VerifyDbSummarySchema = z.object({
    siteUsageDays: z.number().optional(),
    videoMetaCount: z.number().optional(),
    totalBytes: z.number().optional(),
    todayUsage: z.record(z.string(), z.number()).optional(),
    todayUploads: z.record(z.string(), z.number()).optional(),
    todayWatchHistory: z.record(z.string(), z.number()).optional(),
});

const FrameIframeSchema = z.object({
    src: z.string(),
    sandbox: z.string().nullable(),
    allow: z.string().nullable(),
});

const MediaElementStateSchema = z.object({
    index: z.number().int().nonnegative(),
    tag: z.enum(["video", "audio"]),
    src: z.string(),
    currentSrc: z.string(),
    paused: z.boolean(),
    ended: z.boolean(),
    muted: z.boolean(),
    currentTime: z.number(),
    duration: z.number().nullable(),
    readyState: z.number().int(),
    networkState: z.number().int(),
    videoWidth: z.number().int(),
    videoHeight: z.number().int(),
    buffered: z.array(z.tuple([z.number(), z.number()])),
});
export type MediaElementState = z.infer<typeof MediaElementStateSchema>;

const FrameInfoSchema = z.object({
    index: z.number().int().nonnegative(),
    isMain: z.boolean(),
    name: z.string(),
    url: z.string(),
    origin: z.string(),
    title: z.string(),
    iframes: z.array(FrameIframeSchema),
    media: z.array(MediaElementStateSchema),
    error: z.string().optional(),
});
export type FrameInfo = z.infer<typeof FrameInfoSchema>;

const MediaControlResultSchema = z.object({
    action: MediaActionSchema,
    frameIndex: z.number().int().nonnegative(),
    frameUrl: z.string(),
    element: MediaElementStateSchema,
});

const NetworkEntrySchema = z.object({
    url: z.string(),
    method: z.string(),
    status: z.number().int(),
    resourceType: z.string(),
    frameUrl: z.string(),
    fromServiceWorker: z.boolean(),
    contentType: z.string(),
    contentLength: z.number().int().positive().nullable(),
    contentRange: z.string().nullable(),
    contentEncoding: z.string().nullable(),
    transferEncoding: z.string().nullable(),
    reqRange: z.string().nullable(),
    encodedBodySize: z.number().nonnegative(),
    encodedHeadersSize: z.number().nonnegative(),
    isBlobOrData: z.boolean(),
    ts: z.number(),
    manifestText: z.string().optional(),
});
export type NetworkEntry = z.infer<typeof NetworkEntrySchema>;

const NetworkWithoutContentLengthItemSchema = z.object({
    url: z.string(),
    status: z.number().int(),
    resourceType: z.string(),
    contentType: z.string(),
    encodedBodySize: z.number().nonnegative(),
    transferEncoding: z.string().nullable(),
    contentEncoding: z.string().nullable(),
});

const NetworkSummarySchema = z.object({
    totalRecorded: z.number().int().nonnegative(),
    wireCount: z.number().int().nonnegative(),
    wireContentLengthSum: z.number().nonnegative(),
    wireWithoutContentLengthCount: z.number().int().nonnegative(),
    wireWithoutContentLengthBytes: z.number().nonnegative(),
    topWithoutContentLength: z.array(NetworkWithoutContentLengthItemSchema),
    wireEncodedBodyTotal: z.number().nonnegative(),
    wireEncodedHeadersTotal: z.number().nonnegative(),
    blobOrDataCount: z.number().int().nonnegative(),
    blobOrDataBytes: z.number().nonnegative(),
    dbTotalBytes: z.number().nonnegative(),
    dbTodayUsage: z.record(z.string(), z.number()),
    coveragePct: z.number().nullable(),
});
export type NetworkSummary = z.infer<typeof NetworkSummarySchema>;

const NetworkPayloadSchema = z.object({
    cleared: z.boolean(),
    totalMatched: z.number().int().nonnegative(),
    summary: NetworkSummarySchema,
    entries: z.array(NetworkEntrySchema),
});

export const VerifyResponseSchema = z.looseObject({
    ok: z.boolean().optional(),
    error: z.string().optional(),
    pid: z.number().optional(),
    surface: z.string().optional(),
    ready: z.boolean().optional(),
    issueCount: z.number().optional(),
    issues: z.array(RuntimeIssueSchema).optional(),
    newIssues: z.array(RuntimeIssueSchema).optional(),
    page: VerifyPageSummarySchema.optional(),
    frameUrl: z.string().optional(),
    aria: z.string().optional(),
    frames: z.array(FrameInfoSchema).optional(),
    media: MediaControlResultSchema.optional(),
    network: NetworkPayloadSchema.optional(),
    suggestedFilename: z.string().optional(),
    bytes: z.number().optional(),
    path: z.string().optional(),
    badge: z
        .object({
            text: z.string().optional(),
            color: z.unknown().optional(),
        })
        .optional(),
    db: VerifyDbSummarySchema.optional(),
    storageSync: z.unknown().optional(),
    storageLocal: z.unknown().optional(),
    report: z.unknown().optional(),
});
export type VerifyResponse = z.infer<typeof VerifyResponseSchema>;
