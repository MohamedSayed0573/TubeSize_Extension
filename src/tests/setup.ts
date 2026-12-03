import { afterEach, beforeEach, jest as bunJest } from "bun:test";

// eslint-disable-next-line testing-library/no-manual-cleanup -- bun:test has no global afterEach for RTL auto-cleanup
import { cleanup } from "@testing-library/react";
import { fakeBrowser } from "@webext-core/fake-browser";
import "fake-indexeddb/auto";
import type { Window as HappyDomWindow } from "happy-dom";

import { restoreFetchStubs } from "./fetchStub";
import { DEFAULT_TEST_URL } from "./happyDom";

function installI18nStubs() {
    fakeBrowser.i18n.getUILanguage = () => "en-US";
    fakeBrowser.i18n.getMessage = () => "";
}

installI18nStubs();

// eslint-disable-next-line unicorn/no-global-object-property-assignment
globalThis.chrome = fakeBrowser as unknown as typeof chrome;

beforeEach(() => {
    fakeBrowser.reset();
    installI18nStubs();
    (window as unknown as HappyDomWindow).happyDOM.setURL(DEFAULT_TEST_URL);
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("dir");
    document.documentElement.removeAttribute("lang");
    document.title = "";
});

afterEach(() => {
    bunJest.useRealTimers();
    restoreFetchStubs();
    cleanup();
});

// TODO: Remove once @types/bun declares Bun 1.4.6+ async fake-timer helpers on `jest`.
declare module "bun:test" {
    namespace jest {
        function advanceTimersByTimeAsync(milliseconds: number): Promise<void>;
    }
}
