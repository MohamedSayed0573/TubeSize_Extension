import { afterEach, beforeEach, expect, jest, mock, setSystemTime } from "bun:test";
import { createRequire } from "node:module";

import * as matchers from "@testing-library/jest-dom/matchers";
import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";
import { fakeBrowser } from "@webext-core/fake-browser";
import "fake-indexeddb/auto";
import type { Window as HappyDomWindow } from "happy-dom";

import { removeAllMessageListeners } from "@/messaging";

import { installFakeWebRequest } from "./fakeWebRequest";
import { restoreFetchStubs } from "./fetchStub";
import { DEFAULT_TEST_URL } from "./happyDom";

expect.extend(matchers);

// Recharts' main entry loads hundreds of small files, which takes about 0.4 s. This is the same
// release as one file. It loads when a test imports Recharts.
void mock.module(
    "recharts",
    () => createRequire(import.meta.url)("recharts/umd/Recharts.js") as typeof import("recharts"),
);

declare module "bun:test" {
    interface Matchers<T = unknown> extends TestingLibraryMatchers<
        ReturnType<typeof expect.stringContaining>,
        void
    > {}
}

function installI18nStubs() {
    fakeBrowser.i18n.getUILanguage = () => "en-US";
    fakeBrowser.i18n.getMessage = () => "";
}

// fake-browser leaves runtime.getManifest unimplemented and `reset()` doesn't undo per-file
// overrides, so without a default, UI tests calling getExtensionVersion depend on file order.
function installManifestStub() {
    fakeBrowser.runtime.getManifest = () =>
        ({ version: "0.0.0-test" }) as ReturnType<typeof fakeBrowser.runtime.getManifest>;
}

installI18nStubs();
installManifestStub();
installFakeWebRequest();

globalThis.chrome = fakeBrowser as unknown as typeof chrome;

// Loaded after `chrome` is stubbed: this module graph reads extension storage on import.
const { resetVideoMetadataRecorder } = await import("@/entrypoints/background/usage/videoMetadata");

beforeEach(() => {
    fakeBrowser.reset();
    installI18nStubs();
    installManifestStub();
    installFakeWebRequest();
    (window as unknown as HappyDomWindow).happyDOM.setURL(DEFAULT_TEST_URL);
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("dir");
    document.documentElement.removeAttribute("lang");
    document.title = "";
});

const globalAfterEachHooks = new Set<() => void | Promise<void>>();

export function registerGlobalAfterEach(hook: () => void | Promise<void>) {
    globalAfterEachHooks.add(hook);
}

afterEach(async () => {
    setSystemTime();
    jest.useRealTimers();
    restoreFetchStubs();
    removeAllMessageListeners();
    resetVideoMetadataRecorder();
    for (const hook of globalAfterEachHooks) {
        await hook();
    }
});
