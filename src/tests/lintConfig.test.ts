import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

type RestrictedImportPath = {
    name: string;
    importNames?: string[];
    message?: string;
};

type RestrictedImportPattern = {
    regex?: string;
    group?: string[];
    importNames?: string[];
    message?: string;
};

type RestrictedImportsOption = {
    paths?: RestrictedImportPath[];
    patterns?: RestrictedImportPattern[];
};

type RestrictedProperty = {
    object?: string;
    property?: string;
    message?: string;
};

type RestrictedSyntax = {
    selector: string;
    message?: string;
};

type OxlintOverride = {
    files: string[];
    rules?: Record<string, unknown>;
};

type OxlintConfig = {
    overrides: OxlintOverride[];
};

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const OXLINT_PATH = path.join(REPO_ROOT, ".oxlintrc.json");

function loadOxlintConfig(): OxlintConfig {
    return JSON.parse(readFileSync(OXLINT_PATH, "utf8")) as OxlintConfig;
}

function getRuleOptions(override: OxlintOverride, ruleName: string): unknown[] | null {
    const rule = override.rules?.[ruleName];
    if (!Array.isArray(rule) || rule[0] === "off") return null;
    return rule.slice(1);
}

function isProductionSrcOverride(override: OxlintOverride): boolean {
    return override.files.every(
        (pattern) => pattern.startsWith("src/") && !pattern.startsWith("src/tests/"),
    );
}

function isExactFilePath(pattern: string): boolean {
    return !/[*?[\]{}!]/.test(pattern);
}

function bansAllOtherImportsViaAllowlist(option: RestrictedImportsOption): boolean {
    return (option.patterns ?? []).some(
        (pattern) =>
            Array.isArray(pattern.group) &&
            pattern.group.includes("*") &&
            pattern.group.includes("**"),
    );
}

function blocksPackage(option: RestrictedImportsOption, pkg: string): boolean {
    const inPaths = (option.paths ?? []).some(
        (entry) => entry.name === pkg && (!entry.importNames || entry.importNames.length === 0),
    );
    if (inPaths) return true;

    const inPatterns = (option.patterns ?? []).some((pattern) => {
        if (!pattern.regex || (pattern.importNames && pattern.importNames.length > 0)) {
            return false;
        }
        return new RegExp(pattern.regex).test(pkg);
    });
    if (inPatterns) return true;

    if (bansAllOtherImportsViaAllowlist(option)) {
        const allowlist = (option.patterns ?? []).find(
            (pattern) =>
                Array.isArray(pattern.group) &&
                pattern.group.includes("*") &&
                pattern.group.includes("**"),
        );
        const explicitlyAllowed = (allowlist?.group ?? []).some(
            (entry) => entry === `!${pkg}` || entry.startsWith(`!${pkg}/`),
        );
        return !explicitlyAllowed;
    }

    return false;
}

function blocksReactMemoization(option: RestrictedImportsOption): boolean {
    if (blocksPackage(option, "react")) return true;
    const blockedNames = new Set(
        (option.paths ?? [])
            .filter((entry) => entry.name === "react")
            .flatMap((entry) => entry.importNames ?? []),
    );
    return (
        blockedNames.has("useMemo") && blockedNames.has("useCallback") && blockedNames.has("memo")
    );
}

describe(".oxlintrc.json override invariants", () => {
    const config = loadOxlintConfig();
    const baseSrcOverride = config.overrides.find((ov) => ov.files.includes("src/**/*.{ts,tsx}"));
    const prodOverrides = config.overrides.filter(
        (ov) => ov !== baseSrcOverride && isProductionSrcOverride(ov),
    );

    test("every production src/ override with no-restricted-imports retains baseline restrictions", () => {
        expect(baseSrcOverride).toBeDefined();
        const baseImportOption = getRuleOptions(baseSrcOverride!, "no-restricted-imports")?.[0] as
            | RestrictedImportsOption
            | undefined;
        expect(baseImportOption).toBeDefined();

        const nodePattern = (baseImportOption!.patterns ?? []).find((p) =>
            p.regex?.includes("node:"),
        )?.regex;
        expect(nodePattern).toBeDefined();

        const violations: string[] = [];

        for (const override of prodOverrides) {
            const option = getRuleOptions(override, "no-restricted-imports")?.[0] as
                | RestrictedImportsOption
                | undefined;
            if (!option) continue;
            const label = override.files.join(", ");

            // Every production src/ override must retain the Node/Bun built-in ban.
            const hasNodeBan = (option.patterns ?? []).some((p) => p.regex === nodePattern);
            if (!hasNodeBan) {
                violations.push(`${label} dropped Node/Bun built-in restriction`);
            }

            // Every production src/ override must retain the React Compiler memoization ban
            // (either via paths or by banning `react` outright / via an allowlist group).
            if (!blocksReactMemoization(option)) {
                violations.push(`${label} dropped React useMemo/useCallback/memo restriction`);
            }

            // Only src/messaging.ts may exempt @webext-core/messaging.
            const isMessagingOwner =
                override.files.length === 1 && override.files[0] === "src/messaging.ts";
            if (!isMessagingOwner && !blocksPackage(option, "@webext-core/messaging")) {
                violations.push(`${label} dropped @webext-core/messaging restriction`);
            }

            // Any override that omits the @wxt-dev/storage ban must list exact existing files
            // that actually import @wxt-dev/storage (no stale/dead storage exceptions).
            if (!blocksPackage(option, "@wxt-dev/storage")) {
                for (const file of override.files) {
                    if (!isExactFilePath(file)) {
                        violations.push(
                            `${label} exempts @wxt-dev/storage on a glob instead of exact files`,
                        );
                        continue;
                    }
                    const fullPath = path.join(REPO_ROOT, file);
                    if (!existsSync(fullPath)) {
                        violations.push(`stale .oxlintrc.json override for missing file ${file}`);
                        continue;
                    }
                    const source = readFileSync(fullPath, "utf8");
                    if (!source.includes("@wxt-dev/storage")) {
                        violations.push(
                            `stale .oxlintrc.json storage exception for ${file} (no longer imports @wxt-dev/storage)`,
                        );
                    }
                }
            }
        }

        expect(violations).toEqual([]);
    });

    test("every production src/ override with no-restricted-properties or no-restricted-syntax retains baseline entries", () => {
        expect(baseSrcOverride).toBeDefined();
        const baseProps = (getRuleOptions(baseSrcOverride!, "no-restricted-properties") ??
            []) as RestrictedProperty[];
        const baseSyntax = (getRuleOptions(baseSrcOverride!, "no-restricted-syntax") ??
            []) as RestrictedSyntax[];

        for (const override of prodOverrides) {
            const label = override.files.join(", ");

            const props = getRuleOptions(override, "no-restricted-properties") as
                | RestrictedProperty[]
                | null;
            if (props) {
                for (const baseProp of baseProps) {
                    const retained = props.some(
                        (p) => p.object === baseProp.object && p.property === baseProp.property,
                    );
                    expect(
                        retained,
                        `${label} dropped no-restricted-properties entry ${baseProp.object}.${baseProp.property}`,
                    ).toBe(true);
                }
            }

            const syntax = getRuleOptions(override, "no-restricted-syntax") as
                | RestrictedSyntax[]
                | null;
            if (syntax) {
                for (const baseEntry of baseSyntax) {
                    const retained = syntax.some((s) => s.selector === baseEntry.selector);
                    expect(
                        retained,
                        `${label} dropped no-restricted-syntax selector ${baseEntry.selector}`,
                    ).toBe(true);
                }
            }
        }
    });

    test("every exact-file override in .oxlintrc.json points to an existing file", () => {
        for (const override of config.overrides) {
            for (const file of override.files) {
                if (!isExactFilePath(file)) continue;
                expect(
                    existsSync(path.join(REPO_ROOT, file)),
                    `stale .oxlintrc.json override for missing file ${file}`,
                ).toBe(true);
            }
        }
    });
});
