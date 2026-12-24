import type { MediaEstimate } from "@app-types/platforms.types";
import type { MediaEstimateError } from "@shared/domain/mediaEstimateError";
import { Effect } from "effect";

import {
    parseDashManifest,
    type ParseDashOptions,
} from "@/entrypoints/background/media/dashParser";
import { attempt } from "@/entrypoints/background/media/mediaEffect";
import { fetchBoundedText } from "@/entrypoints/background/media/mediaFetch";

export type GenericDashOptions = ParseDashOptions & {
    timeoutMs?: number;
    maxManifestBytes?: number;
};

export function estimateGenericDash(
    url: string,
    options: GenericDashOptions = {},
): Effect.Effect<MediaEstimate, MediaEstimateError> {
    return fetchBoundedText(url, {
        init: { cache: "no-store", credentials: "include" },
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxManifestBytes,
        fetchErrorPrefix: "Error fetching DASH manifest",
        readErrorPrefix: "Error reading DASH manifest",
    }).pipe(
        Effect.flatMap(({ text: xml }) =>
            attempt(() =>
                parseDashManifest(xml, {
                    durationSeconds: options.durationSeconds,
                    title: options.title,
                }),
            ),
        ),
    );
}
