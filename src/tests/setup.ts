import { afterEach, beforeEach, expect, jest } from "bun:test";

import * as matchers from "@testing-library/jest-dom/matchers";
import type { TestingLibraryMatchers } from "@testing-library/jest-dom/matchers";
// eslint-disable-next-line testing-library/no-manual-cleanup -- bun:test has no global afterEach for RTL auto-cleanup
import { cleanup } from "@testing-library/react";
import { fakeBrowser } from "@webext-core/fake-browser";
import "fake-indexeddb/auto";
import type { Window as HappyDomWindow } from "happy-dom";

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

installI18nStubs();
installFakeWebRequest();

// eslint-disable-next-line unicorn/no-global-object-property-assignment
globalThis.chrome = fakeBrowser as unknown as typeof chrome;

beforeEach(() => {
    fakeBrowser.reset();
    installI18nStubs();
    installFakeWebRequest();
    (window as unknown as HappyDomWindow).happyDOM.setURL(DEFAULT_TEST_URL);
    document.head.innerHTML = "";
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("dir");
    document.documentElement.removeAttribute("lang");
    document.title = "";
});

afterEach(() => {
    jest.useRealTimers();
    restoreFetchStubs();
    cleanup();
});
