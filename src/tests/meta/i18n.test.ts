import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { setLanguage } from "@/i18n/language";
import { t, tPlural } from "@/i18n/t";

import ar from "../../../public/_locales/ar/messages.json";
import en from "../../../public/_locales/en/messages.json";

const ARABIC_ONLY_PLURAL_SUFFIX = /_(two|few|many)$/;
const PLURAL_KEY_SUFFIX = /_(one|other)$/;
const REPO_ROOT = path.resolve(import.meta.dir, "../../..");

function collectSourceFiles(dir: string): string[] {
    const results: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const fullPath = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === "tests") continue;
            results.push(...collectSourceFiles(fullPath));
        } else if (/\.[cm]?[jt]sx?$/.test(entry.name)) {
            results.push(fullPath);
        }
    }
    return results;
}

function extractPlaceholders(message: string): string[] {
    return [...new Set(message.match(/\$[1-9]/g) ?? [])].toSorted();
}

describe("i18n t() and tPlural()", () => {
    afterEach(async () => {
        await setLanguage("en");
    });

    test("returns localized strings for English and Arabic", async () => {
        await setLanguage("en");
        expect(t("settings_header_title")).toBe("Settings");

        await setLanguage("ar");
        expect(t("settings_header_title")).toBe("الإعدادات");
    });

    test("substitutes string and array placeholders and replaces missing values with empty string", async () => {
        await setLanguage("en");
        expect(t("popup_siteUsage", "youtube.com")).toBe("youtube.com Usage");
        expect(t("toast_body", [1080, 500])).toBe(
            "High Data Usage Detected for 1080p. It crosses your 500 MB/hour threshold.",
        );
        expect(t("toast_body", [1080])).toBe(
            "High Data Usage Detected for 1080p. It crosses your  MB/hour threshold.",
        );
    });

    test("selects English and Arabic plural variants with fallback to _other", async () => {
        await setLanguage("en");
        expect(tPlural("dashboard_days", 1)).toBe("Day");
        expect(tPlural("dashboard_days", 5)).toBe("Days");
        expect(tPlural("common_videosCount", 1, [1])).toBe("1 video");
        expect(tPlural("common_videosCount", 3, [3])).toBe("3 videos");

        await setLanguage("ar");
        expect(tPlural("dashboard_days", 0)).toBe(ar.dashboard_days_other.message);
        expect(tPlural("dashboard_days", 1)).toBe(ar.dashboard_days_one.message);
        expect(tPlural("dashboard_days", 2)).toBe(ar.dashboard_days_two.message);
        expect(tPlural("dashboard_days", 5)).toBe(ar.dashboard_days_few.message);
        expect(tPlural("dashboard_days", 15)).toBe(ar.dashboard_days_many.message);
        expect(tPlural("dashboard_days", 100)).toBe(ar.dashboard_days_other.message);
        expect(tPlural("common_videosCount", 5, [5])).toBe("5 فيديوهات");
    });
});

describe("EN/AR locale parity", () => {
    const enEntries = Object.entries(en) as Array<[string, { message: string }]>;
    const arEntries = Object.entries(ar) as Array<[string, { message: string }]>;
    const enMap = new Map(enEntries);
    const arMap = new Map(arEntries);

    test("has every English key present in Arabic with non-empty messages", () => {
        const missingInAr = enEntries.map(([key]) => key).filter((key) => !arMap.has(key));
        expect(missingInAr).toEqual([]);

        for (const [key, entry] of enEntries) {
            expect(entry.message.trim(), `en:${key}`).not.toBe("");
        }
        for (const [key, entry] of arEntries) {
            expect(entry.message.trim(), `ar:${key}`).not.toBe("");
        }
    });

    test("allows only Arabic _two/_few/_many plural variants beyond English keys", () => {
        const unexpectedInAr = arEntries
            .map(([key]) => key)
            .filter((key) => {
                if (enMap.has(key)) return false;
                if (!ARABIC_ONLY_PLURAL_SUFFIX.test(key)) return true;
                const prefix = key.replace(ARABIC_ONLY_PLURAL_SUFFIX, "");
                return !enMap.has(`${prefix}_other`);
            });
        expect(unexpectedInAr).toEqual([]);
    });

    test("keeps placeholder counts and indices identical between EN and AR", () => {
        for (const [key, enEntry] of enEntries) {
            const arEntry = arMap.get(key);
            expect(arEntry, `missing ar key ${key}`).toBeDefined();
            expect(extractPlaceholders(arEntry!.message), `placeholders for ${key}`).toEqual(
                extractPlaceholders(enEntry.message),
            );
        }

        for (const [key, arEntry] of arEntries) {
            if (!ARABIC_ONLY_PLURAL_SUFFIX.test(key)) continue;
            const baseKey = `${key.replace(ARABIC_ONLY_PLURAL_SUFFIX, "")}_other`;
            const enBase = enMap.get(baseKey);
            expect(enBase, `missing en base key ${baseKey} for ${key}`).toBeDefined();
            expect(extractPlaceholders(arEntry.message), `placeholders for ${key}`).toEqual(
                extractPlaceholders(enBase!.message),
            );
        }
    });

    test("has no placeholders blocks or Arabic descriptions on keys shared with English", () => {
        const enPlaceholderKeys = Object.entries(en)
            .filter(([, entry]) => Object.hasOwn(entry, "placeholders"))
            .map(([key]) => key);
        const arPlaceholderKeys = Object.entries(ar)
            .filter(([, entry]) => Object.hasOwn(entry, "placeholders"))
            .map(([key]) => key);
        const arSharedDescriptionKeys = Object.entries(ar)
            .filter(([key, entry]) => Object.hasOwn(en, key) && Object.hasOwn(entry, "description"))
            .map(([key]) => key);

        expect(
            {
                enPlaceholders: enPlaceholderKeys,
                arPlaceholders: arPlaceholderKeys,
                arSharedDescriptions: arSharedDescriptionKeys,
            },
            "Remove placeholders blocks and use $1 in the message instead. Remove Arabic descriptions on keys that exist in English and describe the key in the English catalog instead.",
        ).toEqual({
            enPlaceholders: [],
            arPlaceholders: [],
            arSharedDescriptions: [],
        });
    });

    test("has no unused English locale keys outside manifest and runtime source references", () => {
        const sourceFiles = [
            ...collectSourceFiles(path.join(REPO_ROOT, "src")),
            path.join(REPO_ROOT, "wxt.config.ts"),
        ];
        const corpus = sourceFiles.map((file) => readFileSync(file, "utf8")).join("\n");

        const unusedKeys = enEntries
            .map(([key]) => key)
            .filter((key) => {
                if (corpus.includes(`__MSG_${key}__`)) return false;
                if (corpus.includes(`"${key}"`) || corpus.includes(`'${key}'`)) return false;
                if (PLURAL_KEY_SUFFIX.test(key)) {
                    const prefix = key.replace(PLURAL_KEY_SUFFIX, "");
                    if (corpus.includes(`"${prefix}"`) || corpus.includes(`'${prefix}'`)) {
                        return false;
                    }
                }
                return true;
            });

        expect(unusedKeys).toEqual([]);
    });

    test("content scripts and shared libs never reference extension-page-only locale prefixes stripped from content.js", () => {
        const contentRelevantFiles = [
            ...collectSourceFiles(path.join(REPO_ROOT, "src/entrypoints/content")),
            ...collectSourceFiles(path.join(REPO_ROOT, "src/shared")),
        ];
        const corpus = contentRelevantFiles.map((file) => readFileSync(file, "utf8")).join("\n");
        const strippedKeyRegex =
            /["'](?:dashboard_|settings_|welcome_)[a-zA-Z0-9_]+["']|["'](?:extName|extDescription)["']/g;
        const matches = corpus.match(strippedKeyRegex) ?? [];

        expect(matches).toEqual([]);
    });
});
