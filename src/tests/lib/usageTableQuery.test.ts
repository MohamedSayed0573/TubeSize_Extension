import { describe, expect, test } from "bun:test";

import { getSiteKey, toOrigin, type SiteUsageTotal } from "@shared/domain/domain";
import type { PlatformWatchRow } from "@shared/domain/usageAggregation";
import {
    parseSortKey,
    queryTableRows,
    SITE_TABLE_QUERY,
    VIDEO_TABLE_QUERY,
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
    channelName?: string,
): PlatformWatchRow {
    return {
        mediaId,
        usage,
        date: toDateKey(date)!,
        title,
        channelName,
        channelUrl: undefined,
        thumbnailUrl: undefined,
    };
}

const SITES = [
    site("youtube.com", 500),
    site("drive.google.com", 300),
    site("example.org", 900),
    site("zeta.io", 100),
    site("mail.google.com", 200),
];

const VIDEOS = [
    video("a", 200, "2026-03-02", "Café Lofi Beats", "Chill Hop"),
    video("b", 900, "2026-03-01", "Rust in 100 seconds", "Fireship"),
    video("c", 50, "2026-03-05", undefined, "Unknown Channel"),
    video("d", 400, "2026-03-05", "Beats to study to", "Lofi Girl"),
];

const ids = (rows: readonly PlatformWatchRow[]) => rows.map((row) => row.mediaId);
const hosts = (rows: readonly SiteUsageTotal[]) => rows.map((row): string => row.site);

describe("queryTableRows: search", () => {
    test("matches site domains case-insensitively", () => {
        const rows = queryTableRows(SITES, SITE_TABLE_QUERY, { query: "GOOGLE", sort: "largest" });
        expect(hosts(rows)).toEqual(["drive.google.com", "mail.google.com"]);
    });

    test("matches the site label, not only the domain", () => {
        const rows = queryTableRows(SITES, SITE_TABLE_QUERY, { query: "gmail", sort: "largest" });
        expect(hosts(rows)).toEqual(["mail.google.com"]);
    });

    test("matches video titles and channel names, requiring every term", () => {
        expect(
            ids(queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "fireship", sort: "largest" })),
        ).toEqual(["b"]);
        expect(
            ids(queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "lofi", sort: "largest" })),
        ).toEqual(["d", "a"]);
        expect(
            ids(queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "lofi girl", sort: "largest" })),
        ).toEqual(["d"]);
    });

    test("ignores diacritics and surrounding whitespace", () => {
        const rows = queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, {
            query: "  cafe ",
            sort: "largest",
        });
        expect(ids(rows)).toEqual(["a"]);
    });

    test("returns every row for a blank query and none for a miss", () => {
        expect(
            queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "   ", sort: "largest" }),
        ).toHaveLength(4);
        expect(
            queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "zzz", sort: "largest" }),
        ).toEqual([]);
    });
});

describe("queryTableRows: sort", () => {
    test("orders sites by data used or by name", () => {
        expect(
            hosts(queryTableRows(SITES, SITE_TABLE_QUERY, { query: "", sort: "largest" })),
        ).toEqual(["example.org", "youtube.com", "drive.google.com", "mail.google.com", "zeta.io"]);
        expect(
            hosts(queryTableRows(SITES, SITE_TABLE_QUERY, { query: "", sort: "smallest" })),
        ).toEqual(["zeta.io", "mail.google.com", "drive.google.com", "youtube.com", "example.org"]);
        expect(hosts(queryTableRows(SITES, SITE_TABLE_QUERY, { query: "", sort: "name" }))).toEqual(
            ["drive.google.com", "example.org", "mail.google.com", "youtube.com", "zeta.io"],
        );
    });

    test("orders videos by date with the larger entry first on the same day", () => {
        expect(
            ids(queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "", sort: "newest" })),
        ).toEqual(["d", "c", "a", "b"]);
        expect(
            ids(queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "", sort: "oldest" })),
        ).toEqual(["b", "a", "d", "c"]);
    });

    test("orders videos by title with untitled entries last", () => {
        expect(
            ids(queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "", sort: "title" })),
        ).toEqual(["d", "a", "b", "c"]);
    });

    test("does not mutate the input rows", () => {
        const before = ids(VIDEOS);
        queryTableRows(VIDEOS, VIDEO_TABLE_QUERY, { query: "", sort: "smallest" });
        expect(ids(VIDEOS)).toEqual(before);
    });
});

describe("parseSortKey", () => {
    test("accepts known keys and falls back to the default otherwise", () => {
        expect(parseSortKey(VIDEO_TABLE_QUERY, "newest")).toBe("newest");
        expect(parseSortKey(VIDEO_TABLE_QUERY, "toString")).toBe("largest");
        expect(parseSortKey(VIDEO_TABLE_QUERY, "bogus")).toBe("largest");
        expect(parseSortKey(SITE_TABLE_QUERY, null)).toBe("largest");
        expect(parseSortKey(SITE_TABLE_QUERY, "newest")).toBe("largest");
    });
});
