import { afterEach, beforeEach, expect, jest, setSystemTime } from "bun:test";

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

function installRuntimeStubs() {
    fakeBrowser.runtime.getManifest = () =>
        ({ version: "0.0.0" }) as ReturnType<typeof fakeBrowser.runtime.getManifest>;
}

installI18nStubs();
installRuntimeStubs();
installFakeWebRequest();

// eslint-disable-next-line unicorn/no-global-object-property-assignment
globalThis.chrome = fakeBrowser as unknown as typeof chrome;

beforeEach(() => {
    fakeBrowser.reset();
    installI18nStubs();
    installRuntimeStubs();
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
    for (const hook of globalAfterEachHooks) {
        await hook();
    }
});
