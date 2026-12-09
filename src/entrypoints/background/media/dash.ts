import type { MediaEstimate } from "@app-types/platforms.types";

import {
    parseDashManifest,
    type ParseDashOptions,
} from "@/entrypoints/background/media/dashParser";
import { fetchBoundedText } from "@/entrypoints/background/media/mediaFetch";

export type GenericDashOptions = ParseDashOptions & {
    timeoutMs?: number;
    maxManifestBytes?: number;
};

export async function estimateGenericDash(
    url: string,
    options: GenericDashOptions = {},
): Promise<MediaEstimate> {
    const { text: xml } = await fetchBoundedText(url, {
        init: { cache: "no-store", credentials: "include" },
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxManifestBytes,
        fetchErrorPrefix: "Error fetching DASH manifest",
        readErrorPrefix: "Error reading DASH manifest",
    });

    return parseDashManifest(xml, {
        durationSeconds: options.durationSeconds,
        title: options.title,
    });
}
