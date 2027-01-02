import { createRequire } from "node:module";

import type * as Playwright from "@playwright/test";

const require = createRequire(import.meta.url);

/**
 * Playwright takes about half a second to load, so callers load it when they need a browser. The
 * `verify` CLI's help and the unit tests of its helpers never do.
 */
export function loadPlaywright(): typeof Playwright {
    return require("@playwright/test") as typeof Playwright;
}
