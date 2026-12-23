import { describe, expect, test } from "bun:test";

import { getSiteKey, toOrigin, type SiteUsageTotal } from "@shared/domain/domain";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import {
    parseSortKey,
    queryTableRows,
    SITE_TABLE_QUERY,
    VIDEO_TABLE_QUERY,
    type SiteSortKey,
    type VideoSortKey,
} from "@shared/domain/usageTableQuery";
import { toDateKey } from "@shared/utils/dateUtils";

function site(host: string, bytes: number): SiteUsageTotal {
    const origin = toOrigin(`https://${host}`)!;
    return { site: getSiteKey(origin), bytes, origin };
}

function video(
    mediaId: string,
    usage: number,
    date: string,
    title: string | undefined,
    channelName: string,
): PlatformWatchRow {
    const noLinks = { channelUrl: undefined, thumbnailUrl: undefined };
    return { mediaId, usage, date: toDateKey(date)!, title, channelName, ...noLinks };
}

const SITES = [
    site("youtube.com", 500),
    site("drive.google.com", 300),
    site("example.org", 900),
    site("zeta.io", 100),
    site("mail.google.com", 200),
];

const VIDEOS = [
    video("a", 200, "2026-03-02", "Crème Lofi Beats", "Chill Hop"),
    video("b", 900, "2026-03-01", "Rust in 100 seconds", "Fireship"),
    video("c", 50, "2026-03-05", undefined, "Unknown Channel"),
    video("d", 400, "2026-03-05", "Beats to study to", "Lofi Girl"),
];

const siteHosts = (query: string, sort: SiteSortKey = "largest") =>
    queryTableRows(SITES, SITE_TABLE_QUERY, { query, sort }).map((row): string => row.site);
const videoIds = (query: string, sort: VideoSortKey = "largest") =>
    queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query, sort }).map((row) => row.mediaId);

describe("queryTableRows: search", () => {
    test("matches site domains and labels case-insensitively", () => {
        expect(siteHosts("GOOGLE")).toEqual(["drive.google.com", "mail.google.com"]);
        expect(siteHosts("gmail")).toEqual(["mail.google.com"]);
    });

    test("matches video titles and channel names, requiring every term", () => {
        expect(videoIds("fireship")).toEqual(["b"]);
        expect(videoIds("lofi")).toEqual(["d", "a"]);
        expect(videoIds("lofi girl")).toEqual(["d"]);
    });

    test("ignores diacritics and surrounding whitespace", () => {
        expect(videoIds("  creme ")).toEqual(["a"]);
    });
});

describe("queryTableRows: sort", () => {
    test("orders sites by data used or by name", () => {
        const bySize = [
            "example.org",
            "youtube.com",
            "drive.google.com",
            "mail.google.com",
            "zeta.io",
        ];
        expect(siteHosts("", "largest")).toEqual(bySize);
        expect(siteHosts("", "smallest")).toEqual(bySize.toReversed());
        expect(siteHosts("", "name")).toEqual(bySize.toSorted());
    });

    test("orders videos by size, by date with same-day ties largest first, or by title with untitled last", () => {
        expect(videoIds("", "largest")).toEqual(["b", "d", "a", "c"]);
        expect(videoIds("", "smallest")).toEqual(["c", "a", "d", "b"]);
        expect(videoIds("", "newest")).toEqual(["d", "c", "a", "b"]);
        expect(videoIds("", "oldest")).toEqual(["b", "a", "d", "c"]);
        expect(videoIds("", "title")).toEqual(["d", "a", "b", "c"]);
    });
});

test("parseSortKey accepts the table's own keys and falls back to the default otherwise", () => {
    expect(parseSortKey(VIDEO_TABLE_QUERY, "newest")).toBe("newest");
    expect(parseSortKey(VIDEO_TABLE_QUERY, "toString")).toBe("largest");
    expect(parseSortKey(SITE_TABLE_QUERY, "newest")).toBe("largest");
});
