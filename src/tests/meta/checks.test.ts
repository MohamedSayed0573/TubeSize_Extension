import { describe, expect, test } from "bun:test";

import { isProvableFix } from "../../../scripts/checks/fixTests";
import { findNewComments, parseAddedLines } from "../../../scripts/checks/newComments";

function checkDiff(diff: string, source: string) {
    const added = parseAddedLines(["+++ b/src/a.ts", diff].join("\n")).get("src/a.ts")!;
    return findNewComments(source, added).map(({ line }) => line);
}

describe("check:comments", () => {
    test.each([
        ["a line comment", "// Adds one."],
        ["a doc comment", "/** Adds one. */"],
        ["a comment after code", "add(1); // adds one"],
        ["a JSX comment", "{/* the total */}"],
    ])("reports %s", (_, line) => {
        expect(checkDiff(`@@ -0,0 +1 @@\n+${line}`, line)).toEqual([1]);
    });

    test.each([
        ["code without a comment", 'open("https://example.com"); *findOptions(root) {'],
        ["an outside fact", "// External: Firefox has no `initiator`."],
        ["a lint exception", "// eslint-disable-next-line no-await-in-loop -- one at a time"],
        ["a gated TODO", "// TODO: remove when Bun 1.6 is stable"],
    ])("accepts %s", (_, line) => {
        expect(checkDiff(`@@ -0,0 +1 @@\n+${line}`, line)).toEqual([]);
    });

    test("accepts a comment that only moved", () => {
        const diff = "@@ -5 +0,0 @@\n-    // Adds one.\n@@ -0,0 +1 @@\n+// Adds one.";
        expect(checkDiff(diff, "// Adds one.")).toEqual([]);
    });

    test("ignores comments that were already there", () => {
        expect(checkDiff("@@ -0,0 +2 @@\n+add(1);", "// Adds one.\nadd(1);")).toEqual([]);
    });
});

describe("check:fix-tests", () => {
    const code = "src/badge.ts";
    const testFile = "src/tests/lib/usage.test.ts";

    test.each<[string, string, string[], boolean]>([
        ["a fix with code and a test", "fix(badge): keep the count", [code, testFile], true],
        ["a fix without a scope", "fix: keep the count", [code, testFile], true],
        ["a refactor", "refactor(badge): split it", [code, testFile], false],
        ["a fix that only changes tests", "fix(tests): wait longer", [testFile], false],
        ["a fix without tests", "fix(popup): align the icon", [code], false],
        ["a fix that only changes a test helper", "fix: x", [code, "src/tests/setup.ts"], false],
    ])("%s", (_, subject, files, expected) => {
        expect(isProvableFix(subject, files)).toBe(expected);
    });
});
