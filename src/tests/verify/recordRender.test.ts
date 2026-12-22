import { describe, expect, test } from "bun:test";

import {
    buildCaptionTimeline,
    buildCursorExpression,
    findDemoWarnings,
} from "../../../scripts/verify/recordRender";
import { easeCursor } from "../../../scripts/verify/recordStage";

describe("buildCaptionTimeline", () => {
    test("each caption lasts until the next one, and the last until the end", () => {
        expect(
            buildCaptionTimeline(
                [
                    { at: 0, text: "a" },
                    { at: 4, text: "b" },
                ],
                10,
            ),
        ).toEqual([
            { text: "a", seconds: 4 },
            { text: "b", seconds: 6 },
        ]);
    });

    test("leaves the strip empty before a late first caption", () => {
        expect(buildCaptionTimeline([{ at: 3, text: "a" }], 10)).toEqual([
            { text: "", seconds: 3 },
            { text: "a", seconds: 7 },
        ]);
    });

    test("covers a demo without captions, and drops a caption replaced at once", () => {
        expect(buildCaptionTimeline([], 10)).toEqual([{ text: "", seconds: 10 }]);
        expect(
            buildCaptionTimeline(
                [
                    { at: 0, text: "a" },
                    { at: 0, text: "b" },
                ],
                10,
            ),
        ).toEqual([{ text: "b", seconds: 10 }]);
    });
});

const clip = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Evaluates the subset of ffmpeg's expression language that the cursor uses. */
function evaluateAt(expression: string, t: number): number {
    // eslint-disable-next-line typescript/no-implied-eval -- the expression comes from our own code
    const run = new Function("t", "clip", "pow", `return ${expression}`) as (
        t: number,
        clipFn: typeof clip,
        pow: typeof Math.pow,
    ) => number;
    return run(t, clip, Math.pow);
}

describe("buildCursorExpression", () => {
    const moves = [
        { at: 1, seconds: 0.5, from: { x: 100, y: 50 }, to: { x: 300, y: 50 } },
        { at: 3, seconds: 1, from: { x: 300, y: 50 }, to: { x: 200, y: 400 } },
    ];

    test("rests between moves, at the scaled CSS position", () => {
        const x = buildCursorExpression(100, moves, "x", 2);
        expect(evaluateAt(x, 0)).toBeCloseTo(200);
        expect(evaluateAt(x, 1.5)).toBeCloseTo(600);
        expect(evaluateAt(x, 2.9)).toBeCloseTo(600);
        expect(evaluateAt(x, 9)).toBeCloseTo(400);
    });

    test("draws the same curve the real mouse follows while filming", () => {
        const y = buildCursorExpression(50, moves, "y", 2);
        expect(evaluateAt(y, 3.3)).toBeCloseTo((50 + 350 * easeCursor(0.3)) * 2, 1);
    });
});

describe("findDemoWarnings", () => {
    test("accepts a short, small demo", () => {
        expect(findDemoWarnings({ seconds: 45, bytes: 10_000_000 })).toEqual([]);
    });

    test("flags a long and a heavy demo", () => {
        expect(findDemoWarnings({ seconds: 61, bytes: 12_500_000 })).toEqual([
            "61s long; aim for 45s or less",
            "12.5 MB; GitHub's free upload limit is 10 MB",
        ]);
    });
});
