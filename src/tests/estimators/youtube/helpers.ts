import fs from "node:fs";
import path from "node:path";

import type { ytInitialPlayerResponse } from "@/entrypoints/background/platforms/youtube/innertube";

export function readAsset(name: string): string {
    return fs.readFileSync(path.join(process.cwd(), "src", "tests", "assets", name), "utf8").trim();
}

export function readJsonAsset(name: string): ytInitialPlayerResponse {
    return JSON.parse(readAsset(name)) as ytInitialPlayerResponse;
}

export function wrapPlayer(payload: Record<string, unknown>): string {
    return `<script>var ytInitialPlayerResponse = ${JSON.stringify(payload)};</script>`;
}
