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
});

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

export const ScreenshotRequestSchema = z.object({
    path: z.string().min(1),
});

export const SeedRequestSchema = z.object({
    mode: SeedModeSchema.default("full"),
    lang: LangSchema.optional(),
});

export const PerfPopupRequestSchema = z.object({
    target: z.string().min(1).default("fixture:youtube-vod"),
    runs: z.number().int().positive().max(20).default(3),
    cached: z.boolean().default(false),
});

export const PerfDashboardRequestSchema = z.object({
    target: z.string().min(1).default("daily"),
    runs: z.number().int().positive().max(20).default(3),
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
    todayWatchHistory: z.record(z.string(), z.number()).optional(),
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
    aria: z.string().optional(),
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
