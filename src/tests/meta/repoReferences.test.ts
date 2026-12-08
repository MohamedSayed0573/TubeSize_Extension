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

type RestrictedImportEntry =
    | string
    | {
          name?: string;
          group?: string[];
          regex?: string;
          importNames?: string[];
          allowImportNames?: string[];
          importNamePattern?: string;
          allowImportNamePattern?: string;
      };

type RestrictedImportsOption =
    | RestrictedImportEntry
    | {
          paths?: RestrictedImportEntry[];
          patterns?: RestrictedImportEntry[];
      };

function hasSymbolScope(entry: RestrictedImportEntry): boolean {
    if (typeof entry === "string") return false;
    return (
        (Array.isArray(entry.importNames) && entry.importNames.length > 0) ||
        (Array.isArray(entry.allowImportNames) && entry.allowImportNames.length > 0) ||
        (typeof entry.importNamePattern === "string" && entry.importNamePattern.length > 0) ||
        (typeof entry.allowImportNamePattern === "string" &&
            entry.allowImportNamePattern.length > 0)
    );
}

function findWholeModuleOxlintImportBans(config: {
    rules?: Record<string, unknown>;
    overrides?: Array<{ files?: string[]; rules?: Record<string, unknown> }>;
}): string[] {
    const violations: string[] = [];

    const checkEntry = (scope: string, entry: RestrictedImportEntry) => {
        if (hasSymbolScope(entry)) return;
        const target =
            typeof entry === "string"
                ? entry
                : (entry.name ?? entry.regex ?? entry.group?.join(", ") ?? JSON.stringify(entry));
        violations.push(
            `${scope} restricts whole module "${target}" in .oxlintrc.json; move module-graph boundaries to .dependency-cruiser.cjs and reserve no-restricted-imports for symbol-level importNames.`,
        );
    };

    const checkRule = (scope: string, rule: unknown) => {
        if (!Array.isArray(rule) || rule[0] === "off" || rule[0] === 0) return;
        for (const option of rule.slice(1) as RestrictedImportsOption[]) {
            if (
                typeof option === "object" &&
                option !== null &&
                ("paths" in option || "patterns" in option)
            ) {
                for (const entry of option.paths ?? []) checkEntry(scope, entry);
                for (const entry of option.patterns ?? []) checkEntry(scope, entry);
            } else {
                checkEntry(scope, option as RestrictedImportEntry);
            }
        }
    };

    checkRule("root", config.rules?.["no-restricted-imports"]);
    for (const override of config.overrides ?? []) {
        const scope = `overrides[${(override.files ?? []).join(", ")}]`;
        checkRule(scope, override.rules?.["no-restricted-imports"]);
    }

    return violations;
}

describe("repo file references", () => {
    test("every .oxlintrc.json override pattern and plugin entryPoint matches existing files", () => {
        const raw = readFileSync(path.join(REPO_ROOT, ".oxlintrc.json"), "utf8");
        const config = Bun.JSONC.parse(raw) as {
            settings?: {
                "better-tailwindcss"?: { entryPoint?: string };
            };
            overrides?: Array<{ files?: string[] }>;
        };

        const missing: string[] = [];

        const entryPoint = config.settings?.["better-tailwindcss"]?.entryPoint;
        if (entryPoint && !pathOrGlobExists(entryPoint)) {
            missing.push(`settings.better-tailwindcss.entryPoint: ${entryPoint}`);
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

    test("every .oxlintrc.json no-restricted-imports rule is symbol-scoped (module boundaries belong in .dependency-cruiser.cjs)", () => {
        const raw = readFileSync(path.join(REPO_ROOT, ".oxlintrc.json"), "utf8");
        const config = Bun.JSONC.parse(raw) as {
            rules?: Record<string, unknown>;
            overrides?: Array<{ files?: string[]; rules?: Record<string, unknown> }>;
        };

        expect(findWholeModuleOxlintImportBans(config)).toEqual([]);
        expect(
            findWholeModuleOxlintImportBans({
                overrides: [
                    {
                        files: ["src/pages/**/*.{ts,tsx}"],
                        rules: {
                            "no-restricted-imports": [
                                "error",
                                {
                                    paths: ["happy-dom", { name: "@lib/popupPrefs" }],
                                    patterns: [{ regex: "^src/db" }],
                                },
                            ],
                        },
                    },
                ],
            }),
        ).toHaveLength(3);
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

    test(".github/workflows/ci.yml runs every check in package.json#all", () => {
        const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
            scripts?: Record<string, string>;
        };
        const scripts = pkg.scripts ?? {};
        const allCommand = scripts.all;
        expect(allCommand).toBeDefined();

        const ciYaml = readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8");
        const ciRunCommands = [...ciYaml.matchAll(/^\s*run:\s*(.+)$/gm)].map((m) => m[1]!.trim());

        if (ciRunCommands.some((cmd) => /\bbun\s+run\s+all\b/.test(cmd))) {
            return;
        }

        const ciScriptAliases: Record<string, string> = {
            "prettier:write": "prettier:check",
        };
        const expected = extractAllScriptInvocations(allCommand!);
        expect(expected.length).toBeGreaterThan(0);

        const missing = expected
            .filter(({ scriptName, invocation }) => {
                const ciScriptName = ciScriptAliases[scriptName] ?? scriptName;
                const ciInvocation = `bun run ${ciScriptName}`;
                const expanded = scripts[ciScriptName]?.trim();
                const scriptRe = new RegExp(
                    `\\bbun\\s+run\\s+${ciScriptName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s|$)`,
                );
                return !ciRunCommands.some(
                    (cmd) =>
                        cmd === invocation ||
                        cmd === ciInvocation ||
                        scriptRe.test(cmd) ||
                        (expanded !== undefined && cmd === expanded),
                );
            })
            .map(({ invocation }) => invocation);

        expect(missing).toEqual([]);
    });
});
