import { describe, expect, test } from "bun:test";

import { compareReports, flattenMetrics } from "../../../scripts/verify/cli/perfCommand";
import { summarizeColdWarm } from "../../../scripts/verify/perf";

describe("summarizeColdWarm", () => {
    test("reports the first run as cold and summarizes the rest as warm", () => {
        const s = summarizeColdWarm([500, 300, 200, 400, 100]);
        expect(s.coldMs).toBe(500);
        expect(s.warm).toMatchObject({ runs: 4, min: 100, median: 250, max: 400 });
    });

    test("has no warm summary for a single run or none at all", () => {
        expect(summarizeColdWarm([42])).toEqual({ coldMs: 42, warm: null });
        expect(summarizeColdWarm([])).toEqual({ coldMs: 0, warm: null });
    });
});

describe("perf --compare", () => {
    test("flattens numeric leaves, skipping per-run samples and redundant summary stats", () => {
        const flat = flattenMetrics({
            summary: { openToSettledMs: { coldMs: 450, warm: { median: 390, min: 380, runs: 4 } } },
            samples: [{ run: 1, openToSettledMs: 450 }],
            target: "fixture:youtube-vod",
        });
        expect([...flat]).toEqual([
            ["summary.openToSettledMs.coldMs", 450],
            ["summary.openToSettledMs.warm.median", 390],
        ]);
    });

    test("compares shared metrics, largest relative change first", () => {
        const rows = compareReports(
            { a: { median: 100 }, b: 50, onlyBaseline: 1, zero: 0 },
            { a: { median: 110 }, b: 25, onlyCurrent: 2, zero: 3 },
        );
        expect(rows).toEqual([
            { metric: "b", baseline: 50, current: 25, delta: -25, percent: -50 },
            { metric: "a.median", baseline: 100, current: 110, delta: 10, percent: 10 },
            { metric: "zero", baseline: 0, current: 3, delta: 3, percent: null },
        ]);
    });
});
