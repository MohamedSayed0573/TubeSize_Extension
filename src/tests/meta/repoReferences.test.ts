import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

const TOP_LEVEL_DIRS = new Set(
    readdirSync(REPO_ROOT, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name !== "node_modules")
        .map((entry) => entry.name),
);

function hasGlobMatch(pattern: string): boolean {
    const glob = new Bun.Glob(pattern);
    for (const match of glob.scanSync({ cwd: REPO_ROOT, dot: true, onlyFiles: true })) {
        if (match.startsWith("node_modules/") || match.includes("/node_modules/")) continue;
        return true;
    }
    return false;
}

function pathOrGlobExists(ref: string): boolean {
    const normalized = ref.replace(/^\.\//, "");
    if (normalized.includes("*")) {
        return hasGlobMatch(normalized);
    }
    return existsSync(path.join(REPO_ROOT, normalized));
}

function extractDocReferences(markdown: string): string[] {
    const refs = new Set<string>();

    for (const match of markdown.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
        const raw = match[1]?.split("#")[0];
        if (!raw || /^(?:https?:|mailto:|#)/i.test(raw)) continue;
        refs.add(raw);
    }

    for (const match of markdown.matchAll(/`([^`\n]+)`/g)) {
        const token = match[1]?.trim();
        if (!token || /[\s<>]/.test(token)) continue;
        const cleaned = token.replace(/^\.\//, "").split("#")[0] ?? "";
        const slash = cleaned.indexOf("/");
        if (slash > 0 && TOP_LEVEL_DIRS.has(cleaned.slice(0, slash))) {
            refs.add(cleaned);
        }
    }

    return [...refs];
}

function extractScriptNames(command: string, scripts: Record<string, string>): string[] {
    const results: string[] = [];
    for (const rawSegment of command.split("&&")) {
        const segment = rawSegment.trim();
        const parallelMatch = /^bun\s+run\s+--(?:parallel|sequential)\s+(.+)$/.exec(segment);
        if (parallelMatch?.[1]) {
            for (const token of parallelMatch[1].trim().split(/\s+/)) {
                if (token.startsWith("-")) continue;
                const nested = scripts[token];
                if (token.startsWith("all:") && nested) {
                    results.push(...extractScriptNames(nested, scripts));
                } else {
                    results.push(token);
                }
            }
            continue;
        }
        const runMatch = /^bun\s+run\s+(\S+)(?:\s+.*)?$/.exec(segment);
        if (runMatch?.[1]) {
            results.push(runMatch[1]);
        }
    }
    return results;
}

function extractDepcruiseLiteralPaths(config: {
    forbidden?: Array<{
        name?: string;
        from?: { path?: string | string[]; pathNot?: string | string[] };
        to?: { path?: string | string[]; pathNot?: string | string[] };
    }>;
}): Array<{ rule: string; filePath: string }> {
    const refs: Array<{ rule: string; filePath: string }> = [];
    const literalFileRe = /^\^((?:src|scripts)\/(?:[\w/-]|\\\.)+\\\.\w+)\$$/;
    const collect = (rule: string, value: string | string[] | undefined) => {
        if (!value) return;
        const list = Array.isArray(value) ? value : [value];
        for (const pattern of list) {
            const match = literalFileRe.exec(pattern);
            if (match?.[1]) {
                refs.push({ rule, filePath: match[1].replaceAll("\\.", ".") });
            }
        }
    };

    for (const rule of config.forbidden ?? []) {
        const name = rule.name ?? "unnamed";
        collect(name, rule.from?.path);
        collect(name, rule.from?.pathNot);
        collect(name, rule.to?.path);
        collect(name, rule.to?.pathNot);
    }

    return refs;
}

describe("repo file references", () => {
    test("every .oxlintrc.json override pattern and plugin entryPoint matches existing files", () => {
        const raw = readFileSync(path.join(REPO_ROOT, ".oxlintrc.json"), "utf8");
        const config = Bun.JSONC.parse(raw) as {
            settings?: {
                tailwindcss?: { entryPoint?: string };
            };
            overrides?: Array<{ files?: string[] }>;
        };

        const missing: string[] = [];

        const entryPoint = config.settings?.tailwindcss?.entryPoint;
        if (entryPoint && !pathOrGlobExists(entryPoint)) {
            missing.push(`settings.tailwindcss.entryPoint: ${entryPoint}`);
        }

        for (const override of config.overrides ?? []) {
            for (const pattern of override.files ?? []) {
                if (!pathOrGlobExists(pattern)) {
                    missing.push(`overrides.files: ${pattern}`);
                }
            }
        }

        expect(missing).toEqual([]);
    });

    test("every file path referenced in AGENTS.md and GLOSSARY.md exists", () => {
        const missing: string[] = [];

        for (const doc of ["AGENTS.md", "GLOSSARY.md"]) {
            const content = readFileSync(path.join(REPO_ROOT, doc), "utf8");
            for (const ref of extractDocReferences(content)) {
                if (!pathOrGlobExists(ref)) {
                    missing.push(`${doc}: ${ref}`);
                }
            }
        }

        expect(missing).toEqual([]);
    });

    test("tables in AGENTS.md and GLOSSARY.md are not aligned, so editing one row changes one line", () => {
        const aligned = ["AGENTS.md", "GLOSSARY.md"].flatMap((doc) =>
            readFileSync(path.join(REPO_ROOT, doc), "utf8")
                .split("\n")
                .flatMap((row, index) => (/^\|.* {2}\|/.test(row) ? [`${doc}:${index + 1}`] : [])),
        );

        expect(
            aligned,
            "Put the table between <!-- prettier-ignore-start --> and <!-- prettier-ignore-end -->, with one space around each cell.",
        ).toEqual([]);
    });

    test("every literal file path in .dependency-cruiser.cjs exists", () => {
        const config = require(path.join(REPO_ROOT, ".dependency-cruiser.cjs")) as {
            forbidden?: Array<{
                name?: string;
                from?: { path?: string | string[]; pathNot?: string | string[] };
                to?: { path?: string | string[]; pathNot?: string | string[] };
            }>;
        };

        const refs = extractDepcruiseLiteralPaths(config);
        expect(refs.length).toBeGreaterThanOrEqual(10);

        const missing = refs
            .filter(({ filePath }) => !pathOrGlobExists(filePath))
            .map(({ rule, filePath }) => `${rule}: ${filePath}`);

        expect(missing).toEqual([]);
    });

    test(".github/workflows/ci.yml runs every check in package.json#all via all:ci", () => {
        const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
            scripts?: Record<string, string>;
        };
        const scripts = pkg.scripts ?? {};
        const allCommand = scripts.all;
        const allCiCommand = scripts["all:ci"];
        expect(allCommand).toBeDefined();
        expect(allCiCommand).toBeDefined();

        const ciScriptAliases: Record<string, string> = {
            "prettier:write": "prettier:check",
        };
        const expectedFromAll = extractScriptNames(allCommand!, scripts);
        const actualInAllCi = new Set(extractScriptNames(allCiCommand!, scripts));
        expect(expectedFromAll.length).toBeGreaterThan(0);

        const missingFromAllCi = expectedFromAll
            .map((scriptName) => ciScriptAliases[scriptName] ?? scriptName)
            .filter((scriptName) => !actualInAllCi.has(scriptName));
        expect(missingFromAllCi).toEqual([]);
        expect(actualInAllCi.has("build:firefox")).toBe(true);

        const ciYaml = readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
        const ciRunCommands = [...ciYaml.matchAll(/^\s*run:\s*(.+)$/gm)].map((m) => m[1]!.trim());
        expect(ciRunCommands.some((cmd) => /\bbun\s+run\s+all:ci\b/.test(cmd))).toBe(true);
    });
});
