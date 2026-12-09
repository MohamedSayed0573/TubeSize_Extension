// Guards against premature Dexie version bumps and dev-only storage migrations:
// unreleased schema or storage-key changes should be edited in place until a release ships.
import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import path from "node:path";

import { DB_SCHEMA_VERSION } from "@shared/domain/dbSchema";

import { MIGRATIONS } from "@/entrypoints/background/migrations";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

function runGit(args: string[]): string {
    return execFileSync("git", args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
    }).trim();
}

function getReleaseTags(): string[] {
    const raw = runGit(["tag", "-l", "extension-v*", "--sort=-v:refname"]);
    return raw
        ? raw
              .split("\n")
              .map((tag) => tag.trim())
              .filter(Boolean)
        : [];
}

function readGitFileAtTag(tag: string, filePath: string): string | null {
    try {
        return runGit(["show", `${tag}:${filePath}`]);
    } catch {
        return null;
    }
}

function readReleasedDbSchemaVersion(tag: string): number {
    const dbSchemaSource = readGitFileAtTag(tag, "src/lib/dbSchema.ts");
    if (dbSchemaSource) {
        const match = /DB_SCHEMA_VERSION\s*=\s*(\d+)/.exec(dbSchemaSource);
        if (match?.[1]) return Number(match[1]);
    }

    const dbSource = readGitFileAtTag(tag, "src/db.ts");
    if (dbSource) {
        const versions = [...dbSource.matchAll(/\.version\(\s*(\d+)\s*\)/g)].map((m) =>
            Number(m[1]),
        );
        if (versions.length > 0) return Math.max(...versions);
    }

    throw new Error(`Could not determine Dexie schema version at release tag ${tag}`);
}

describe("release-gated migrations", () => {
    test("DB_SCHEMA_VERSION is bumped at most once since the latest shipped release", () => {
        const releaseTags = getReleaseTags();
        expect(releaseTags.length).toBeGreaterThan(0);

        const latestTag = releaseTags[0]!;
        const releasedVersion = readReleasedDbSchemaVersion(latestTag);

        if (DB_SCHEMA_VERSION > releasedVersion + 1) {
            throw new Error(
                `DB_SCHEMA_VERSION is ${DB_SCHEMA_VERSION}, but latest shipped release ${latestTag} was on schema version ${releasedVersion}. ` +
                    `Do not add another Dexie version for unreleased changes — edit version ${releasedVersion + 1} in src/lib/dbSchema.ts and src/db.ts in place.`,
            );
        }

        expect(DB_SCHEMA_VERSION).toBeGreaterThanOrEqual(releasedVersion);
    });

    test("every entry in migrations.ts targets a real shipped extension-v* release tag", () => {
        const releaseTags = new Set(getReleaseTags());
        expect(releaseTags.size).toBeGreaterThan(0);

        const seenNames = new Set<string>();
        for (const migration of MIGRATIONS) {
            if (seenNames.has(migration.name)) {
                throw new Error(
                    `Duplicate migration name "${migration.name}" in src/entrypoints/background/migrations.ts`,
                );
            }
            seenNames.add(migration.name);

            if (!releaseTags.has(migration.fromRelease)) {
                throw new Error(
                    `Migration "${migration.name}" in src/entrypoints/background/migrations.ts references "${migration.fromRelease}", ` +
                        `which is not a shipped extension-v* git tag. Do not add migrations for unreleased dev-only storage keys or shapes.`,
                );
            }
        }
    });
});
