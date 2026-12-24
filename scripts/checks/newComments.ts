import { existsSync, readFileSync } from "node:fs";

import { $ } from "bun";

import { getChangeBase } from "./base";

const CODE_FILES = ["*.ts", "*.tsx", "*.js", "*.mjs", "*.cjs"];
const ALLOWED_COMMENT =
    /External:|TODO|FIXME|eslint-disable|oxlint-disable|@ts-expect-error|<reference /;

interface AddedLines {
    lines: Set<number>;
    removedText: Set<string>;
}

export function parseAddedLines(diff: string): Map<string, AddedLines> {
    const files = new Map<string, AddedLines>();
    const removedText = new Set<string>();
    let current: AddedLines | undefined;
    let line = 0;
    for (const row of diff.split("\n")) {
        const hunk = /^@@ -\S+ \+(\d+)/.exec(row);
        if (row.startsWith("+++ ")) {
            current = { lines: new Set(), removedText };
            files.set(row.slice("+++ b/".length), current);
        } else if (hunk) {
            line = Number(hunk[1]);
        } else if (row.startsWith("+")) {
            current?.lines.add(line);
            line += 1;
        } else if (row.startsWith("-") && !row.startsWith("--- ")) {
            removedText.add(row.slice(1).trim());
        }
    }
    return files;
}

function hasTrailingComment(line: string): boolean {
    const withoutStrings = line.replaceAll(/(["'`])(?:\\.|(?!\1).)*\1/g, '""');
    return /[;,{}()[\]]\s+\/\/\s/.test(withoutStrings);
}

function findComments(source: string): Array<{ start: number; lines: string[] }> {
    const comments: Array<{ start: number; lines: string[] }> = [];
    let open: "line" | "block" | undefined;
    for (const [index, raw] of source.split("\n").entries()) {
        const text = raw.trim();
        const isLineComment = text.startsWith("//");
        const isBlockStart = /^\{?\/\*/.test(text);
        if (open === "block" || (open === "line" && isLineComment)) {
            comments.at(-1)!.lines.push(text);
        } else if (isLineComment || isBlockStart || hasTrailingComment(text)) {
            comments.push({ start: index + 1, lines: [text] });
            open = isLineComment ? "line" : isBlockStart ? "block" : undefined;
        } else {
            open = undefined;
        }
        if (open === "block" && text.includes("*/")) open = undefined;
    }
    return comments;
}

export function findNewComments(
    source: string,
    { lines, removedText }: AddedLines,
): Array<{ line: number; text: string }> {
    return findComments(source)
        .filter((comment) => !comment.lines.some((text) => ALLOWED_COMMENT.test(text)))
        .filter((comment) =>
            comment.lines.some(
                (text, offset) => lines.has(comment.start + offset) && !removedText.has(text),
            ),
        )
        .map((comment) => ({ line: comment.start, text: comment.lines.join(" ") }));
}

if (import.meta.main) {
    const base = await getChangeBase();
    const diffs = [await $`git diff --unified=0 --no-color ${base} -- ${CODE_FILES}`.text()];
    const untracked = await $`git ls-files --others --exclude-standard -- ${CODE_FILES}`.text();
    for (const file of untracked.split("\n").filter(Boolean)) {
        // eslint-disable-next-line no-await-in-loop -- there are rarely more than a few new files
        diffs.push(await $`git diff --no-index --unified=0 /dev/null ${file}`.nothrow().text());
    }

    const problems = [...parseAddedLines(diffs.join("\n"))]
        .filter(([file]) => existsSync(file))
        .flatMap(([file, addedLines]) =>
            findNewComments(readFileSync(file, "utf8"), addedLines).map(
                ({ line, text }) => `  ${file}:${line}  ${text.slice(0, 100)}`,
            ),
        );
    if (problems.length > 0) {
        console.error(
            [
                "New code comments:",
                ...problems,
                "Delete each one, and rename or restructure the code if it is unclear without it.",
                'Keep a comment only for a fact from outside this repo (a browser, site or library), and start it with "External:".',
            ].join("\n"),
        );
        process.exit(1);
    }
}
