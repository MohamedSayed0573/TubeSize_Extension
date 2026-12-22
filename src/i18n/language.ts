import { storage } from "@wxt-dev/storage";

export type Language = "en" | "ar";

const languageItem = storage.defineItem<Language>("sync:language");

let language: Language | undefined;
let unwatchLanguage: (() => void) | undefined;
const listeners = new Set<() => void>();

function browserLanguage(): Language {
    return chrome.i18n.getUILanguage().toLowerCase().startsWith("ar") ? "ar" : "en";
}

function toLanguage(value: unknown): Language {
    return value === "en" || value === "ar" ? value : browserLanguage();
}

function updateLanguage(next: Language): void {
    if (next === language) return;
    language = next;
    for (const listener of listeners) listener();
}

export function getLanguage(): Language {
    return language ?? browserLanguage();
}

/** Loads `sync:language` and keeps `getLanguage()` in sync with later writes from any extension context. */
export async function initializeLanguage(): Promise<void> {
    unwatchLanguage?.();
    unwatchLanguage = languageItem.watch((next) => updateLanguage(toLanguage(next)));
    updateLanguage(toLanguage(await languageItem.getValue()));
}

export function subscribeLanguage(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export async function setLanguage(next: Language): Promise<void> {
    await languageItem.setValue(next);
    updateLanguage(next);
}
