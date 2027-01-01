import type { DateKey, Origin } from "@app-types/types";
import { isOrigin } from "@shared/domain/domain";
import { z } from "zod";

import { isValidDateKey } from "./dateUtils";
import { typedEntries } from "./utils";

const originSchema = z.string().refine(isOrigin, "Invalid origin");

const bytesByOriginSchema: z.ZodType<Record<Origin, number>> = z.record(
    originSchema,
    z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
);

const siteUsageSchema = z
    .object({
        day: z.custom<DateKey>((arg) => typeof arg === "string" && isValidDateKey(arg)),
        usage: bytesByOriginSchema,
        /**
         * The part of `usage` that each site was sent. Missing on a day recorded, even in part,
         * before uploads were told apart: how much of its total was sent is not known.
         */
        uploads: bytesByOriginSchema.optional(),
    })
    .refine(
        ({ usage, uploads = {} }) =>
            typedEntries(uploads).every(([origin, bytes]) => bytes <= (usage[origin] ?? 0)),
        "Uploads exceed a site's total",
    );

export type SiteUsage = z.infer<typeof siteUsageSchema>;

export const ImportSchema = z.array(siteUsageSchema);
