import type { DateKey, Origin } from "@app-types/types";
import { isOrigin } from "@shared/domain/domain";
import { z } from "zod";

import { isValidDateKey } from "./dateUtils";

const originSchema = z.string().refine(isOrigin, "Invalid origin");

const siteUsageSchema = z.object({
    day: z.custom<DateKey>((arg) => typeof arg === "string" && isValidDateKey(arg)),
    usage: z.record(originSchema, z.number().nonnegative().max(Number.MAX_SAFE_INTEGER)),
}) satisfies z.ZodType<{ day: DateKey; usage: Record<Origin, number> }>;

export type SiteUsage = z.infer<typeof siteUsageSchema> & {
    /**
     * The part of `usage` that each site was sent. Missing on a day recorded, even in part, before
     * uploads were told apart: how much of its total was sent is not known.
     */
    uploads?: Record<Origin, number>;
};

export const ImportSchema = z.array(siteUsageSchema);
