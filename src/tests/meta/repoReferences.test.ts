// Guards against silent drift when files are renamed or deleted: neither oxlint
// nor knip flags stale file globs in .oxlintrc.json or broken paths in AGENTS.md / GLOSSARY.md.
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

    // Relative Markdown links: [text](./path#anchor) or [text](path/to/file)
    for (const match of markdown.matchAll(/\[[^\]]+\]\(([^)\s]+)\)/g)) {
        const raw = match[1]?.split("#")[0];
        if (!raw || /^(?:https?:|mailto:|#)/i.test(raw)) continue;
        refs.add(raw);
    }

    // Backticked repo paths rooted at any top-level directory (e.g. `src/...`, `scripts/...`)
    for (const match of markdown.matchAll(/`([^`\n]+)`/g)) {
        const token = match[1]?.trim();
        if (!token || /\s/.test(token)) continue;
        const cleaned = token.replace(/^\.\//, "").split("#")[0] ?? "";
        // Placeholders such as `.scratch/<feature-slug>/` are not literal paths.
        if (cleaned.includes("<") || cleaned.includes(">")) continue;
        const slash = cleaned.indexOf("/");
        if (slash > 0 && TOP_LEVEL_DIRS.has(cleaned.slice(0, slash))) {
            refs.add(cleaned);
        }
    }

    return [...refs];
}

function extractAllScriptInvocations(allCommand: string): Array<{
    scriptName: string;
    invocation: string;
}> {
    const results: Array<{ scriptName: string; invocation: string }> = [];
    for (const rawSegment of allCommand.split("&&")) {
        const segment = rawSegment.trim();
        const parallelMatch = /^bun\s+run\s+--(?:parallel|sequential)\s+(.+)$/.exec(segment);
        if (parallelMatch?.[1]) {
            for (const token of parallelMatch[1].trim().split(/\s+/)) {
                if (token.startsWith("-")) continue;
                results.push({ scriptName: token, invocation: `bun run ${token}` });
            }
            continue;
        }
        const runMatch = /^bun\s+run\s+(\S+)(?:\s+.*)?$/.exec(segment);
        if (runMatch?.[1]) {
            results.push({ scriptName: runMatch[1], invocation: segment });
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
    const literalFileRe = /^\^((?:src|scripts)\/[A-Za-z0-9_./-]+\\.[A-Za-z0-9]+)\$$/;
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

    test("test scripts isolate every suite so browser mocks cannot leak across files", () => {
        const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
            scripts?: Record<string, string>;
        };
        const scripts = pkg.scripts ?? {};
        expect(scripts.test).toContain("--isolate");
        expect(scripts["test:coverage"]).toContain("--isolate");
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
        const expectedFromAll = extractAllScriptInvocations(allCommand!);
        const actualInAllCi = new Set(
            extractAllScriptInvocations(allCiCommand!).map(({ scriptName }) => scriptName),
        );
        expect(expectedFromAll.length).toBeGreaterThan(0);

        const missingFromAllCi = expectedFromAll
            .map(({ scriptName }) => ciScriptAliases[scriptName] ?? scriptName)
            .filter((scriptName) => !actualInAllCi.has(scriptName));
        expect(missingFromAllCi).toEqual([]);
        expect(actualInAllCi.has("build:firefox")).toBe(true);

        // `bun run all` must cover CI, not the other way around: an agent that
        // only runs the documented command must not skip a CI check.
        const actualInAll = new Set(
            extractAllScriptInvocations(allCommand!).map(({ scriptName }) => scriptName),
        );
        expect([...actualInAllCi].filter((scriptName) => !actualInAll.has(scriptName))).toEqual([]);

        const ciYaml = readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
        const ciRunCommands = [...ciYaml.matchAll(/^\s*run:\s*(.+)$/gm)].map((m) => m[1]!.trim());
        expect(ciRunCommands.some((cmd) => /\bbun\s+run\s+all:ci\b/.test(cmd))).toBe(true);
    });
});
