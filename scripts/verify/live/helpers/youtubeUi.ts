import type { Locator, Page } from "@playwright/test";

import { InconclusiveError } from "../types";
import { hasPlayableFormats, readYoutubeTruth, type YoutubePlayerGroundTruth } from "./youtube";

// These find YouTube's elements by role, link, and text, never by the class
// names TubeSize uses, so a renamed class breaks TubeSize and not the check.

export const UI_TIMEOUT_MS = 10_000;

export const VIDEO_LINK = 'a[href*="/watch?v="]:not([href*="list="])';

export function videoIdOf(href: string | null): string {
    return new URL(href ?? "", "https://www.youtube.com").searchParams.get("v") ?? "";
}

export async function isShown(locator: Locator, timeout = UI_TIMEOUT_MS): Promise<boolean> {
    return await locator
        .first()
        .waitFor({ state: "visible", timeout })
        .then(
            () => true,
            () => false,
        );
}

export async function requireTruth(
    page: Page,
    timeoutMs: number,
): Promise<YoutubePlayerGroundTruth> {
    const truth = await readYoutubeTruth(page, timeoutMs);
    if (truth && hasPlayableFormats(truth)) return truth;
    throw new InconclusiveError(
        `YouTube gave no formats for ${page.url()} (${truth?.playabilityStatus ?? "no player response"})`,
    );
}

/** Runs every part so one failure does not hide the others, then reports them together. */
export async function runParts(
    parts: ReadonlyArray<{ name: string; run: () => Promise<void> }>,
): Promise<string> {
    const failures: string[] = [];
    const inconclusive: string[] = [];
    for (const part of parts) {
        try {
            await part.run();
        } catch (err) {
            const message = `${part.name}: ${err instanceof Error ? err.message : String(err)}`;
            (err instanceof InconclusiveError ? inconclusive : failures).push(message);
        }
    }
    const problems = [...failures, ...inconclusive].join(" | ");
    if (failures.length > 0) throw new Error(problems);
    if (inconclusive.length > 0) throw new InconclusiveError(problems);
    return parts.map((part) => part.name).join(", ");
}
