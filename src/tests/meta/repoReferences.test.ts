// Guards against silent drift when files are renamed or deleted: neither oxlint
// nor knip flags stale file globs in .oxlintrc.json or broken paths in AGENTS.md / GLOSSARY.md.
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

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
});
