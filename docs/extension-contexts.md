# Extension Execution Contexts & Runtime Boundaries

Manifest V3 browser extensions do not run in a single JavaScript environment. TubeSize spans **six distinct runtime contexts**, each with its own origin, lifetime, DOM access, `chrome.*` API surface, and trust boundary.

Use this guide before adding or modifying entrypoints, cross-context messages, `chrome.*` API calls, permissions, storage/IndexedDB access, or content-script behavior.

---

## 1. Context Capability Matrix

| Context                                                   | Entrypoint(s)                                                              | Origin & Storage                                                                                        | DOM & `chrome.*` / Web APIs                                                                                                                                                                                        | Lifetime & Key Limits                                                                                                                                                                                                                                                                                    |
| :-------------------------------------------------------- | :------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Background Service Worker**                             | `src/entrypoints/background/index.ts`                                      | `chrome-extension://` — owns IndexedDB (`src/db.ts`) and `@wxt-dev/storage`                             | Full `chrome.*` (`webRequest`, `alarms`, `scripting`, `downloads`, `action`, `tabs`, Chromium-only `webNavigation`) + cross-origin `fetch` via `host_permissions: ["<all_urls>"]`                                  | **No DOM / `window` / `document` / `localStorage`.** Ephemeral worker: attach top-level listeners synchronously at startup; do not rely on in-memory state surviving restarts. **No user gesture** (cannot call `chrome.permissions.request()`).                                                         |
| **Extension Pages (Popup & Dashboard/Settings)**          | `src/entrypoints/popup/`, `src/entrypoints/dashboard/`                     | `chrome-extension://` — shares extension IndexedDB (`src/db.ts`) and `@wxt-dev/storage` with Background | Full DOM + React + Tailwind + extension-page `chrome.*` + **user gesture** (required for `chrome.permissions.request()` in `src/lib/optionalPermissions.ts`)                                                       | **Popup dies immediately when closed** — never host long-lived listeners, timers, or multi-step work there; offload to Background via `@/messaging`. Repo rule: UI/hooks never call `chrome`/`browser`, `@/messaging`, or runtime `src/db.ts` directly — route through `src/hooks/` and `src/lib/`.      |
| **Platform Content Script (`ISOLATED`, `document_idle`)** | `src/entrypoints/content/index.ts`                                         | **Host page origin** (`PLATFORM_MATCH_PATTERNS`, `allFrames: true`)                                     | Shares host page DOM in an isolated JS heap. Narrow `chrome.*` subset only: `runtime` (messaging, `getURL`), `storage`, `i18n`. **No** `tabs`, `webRequest`, `scripting`, `downloads`, `permissions`, or `action`. | `window.indexedDB` / `localStorage` here belong to the website, **not** TubeSize. Repo rule: vanilla DOM only (`vanjs-core`, Shadow DOM, `?inline` CSS), allowlisted `src/lib/` only, Trusted-Types-safe (YouTube), clean up via `ctx.onInvalidated` and guard async continuations with `ctx.isInvalid`. |
| **Usage Bridge (`ISOLATED`, `document_start`)**           | `src/entrypoints/usageBridge.content.ts`                                   | **Host page origin** (`<all_urls>`, `allFrames: true`)                                                  | Same narrow `ISOLATED` surface; uses `sendBackgroundMessage("addUsage", ...)` only                                                                                                                                 | Zero-dependency relay from `MAIN`-world `CustomEvent` (`TUBESIZE_SITE_USAGE`) to Background. **Trust boundary:** validates finite positive numeric `bytes` only; Background derives `Origin` and `WatchHistory` strictly from trusted `sender.tab.url` / `sender.url`.                                   |
| **Generic Observer (`MAIN`, `document_start`)**           | `src/entrypoints/genericObserver.content/index.ts`                         | **Host page's own JS world** (`<all_urls>`, `allFrames: true`, `world: "MAIN"`)                         | **Zero `chrome.*` / `browser.*` APIs** (enforced by `tsconfig.mainWorld.json` with `"types": []`). Shares page JS globals to patch `fetch`, `XMLHttpRequest`, `WebSocket`, `RTCPeerConnection`, and `Worker`.      | Runs alongside untrusted page scripts. Zero external dependencies, no `@/messaging`, no `@wxt-dev/storage`. Communicates out **only** via synchronous `CustomEvent` to `usageBridge.content.ts`.                                                                                                         |
| **Serialized `executeScript` Functions**                  | `scanFrameDom` in `src/entrypoints/background/pageVideos/scanTabVideos.ts` | Authored inside `background/`, executed inside target tab frames                                        | Target frame DOM only                                                                                                                                                                                              | Serialized via `.toString()` by `chrome.scripting.executeScript`: **cannot reference outer imports, module helpers, or closure variables**, and return values must be structured-cloneable.                                                                                                              |

---

## 2. Cross-Context Communication Map

```mermaid
flowchart LR
    MAIN["Generic Observer<br/>(MAIN world, no chrome.*)"] -->|"CustomEvent (bytes only, untrusted)"| BRIDGE["Usage Bridge<br/>(ISOLATED world)"]
    BRIDGE -->|"sendBackgroundMessage('addUsage')"| BG["Background Service Worker<br/>(chrome-extension://)"]
    CONTENT["Platform Content Script<br/>(ISOLATED world)"] -->|"sendBackgroundMessage<br/>(estimateMedia, estimatePlaylist)"| BG
    POPUP["Popup / Dashboard<br/>(chrome-extension://)"] -->|"sendBackgroundMessage<br/>(estimateMedia, estimatePlaylist, scanTabVideos)"| BG
    POPUP -->|"sendTabMessage<br/>(getCurrentResolution)"| CONTENT
    BG <-->|"Shared IndexedDB (src/db.ts)<br/>& @wxt-dev/storage"| POPUP
    BG -.->|"chrome.scripting.executeScript<br/>(serialized scanFrameDom)"| FRAME["Target Tab Frames"]
```

- **Typed RPC only:** All extension messaging goes through [`src/messaging.ts`](../src/messaging.ts) (`sendBackgroundMessage` / `onBackgroundMessage` for `BackgroundProtocolMap`, `sendTabMessage` / `onTabMessage` for `TabProtocolMap`). Never call raw `chrome.runtime.sendMessage` or `chrome.tabs.sendMessage`.
- **Shared persistence:** Background and Extension Pages (Popup, Dashboard/Settings) share the `chrome-extension://` origin, so both can read/write [`src/db.ts`](../src/db.ts) and `@wxt-dev/storage`. Content scripts can access `@wxt-dev/storage` only through allowlisted `src/lib/` modules and must **never** import `src/db.ts`.
- **Trust direction:** Never trust URLs, origins, or media metadata sent from `MAIN` world. `src/entrypoints/background/usage/ingestion.ts` derives `Origin` and `WatchHistory` exclusively from `sender.tab.url` and `sender.url`.

---

## 3. Runtime Gotchas Unit Tests Do Not Catch

Happy DOM (`src/tests/happyDom.ts`) runs all unit tests in a single synthetic DOM environment, which hides several real browser-extension failures:

1. **DOM globals in the Background Service Worker:** `document`, `window`, and `localStorage` exist in unit tests, but throw or are `undefined` in a Chromium MV3 Service Worker. Keep DOM APIs out of `src/entrypoints/background/` and any `src/lib/` helper called from background.
2. **User-gesture loss on optional permissions:** `chrome.permissions.request()` must execute **synchronously** inside a user click handler in an Extension Page (Popup/Settings). Adding `async`/`await` before `requestOptionalPermission` in [`src/lib/optionalPermissions.ts`](../src/lib/optionalPermissions.ts) or calling it from Background breaks Firefox and Chromium gesture checks.
3. **IndexedDB origin mismatch in content scripts:** Calling `indexedDB` inside a content script opens the **host website's** database (e.g. `https://www.youtube.com`), not TubeSize's `chrome-extension://` database.
4. **Popup teardown mid-flight:** Closing the popup immediately destroys its JS context. Long-running or stateful work (manifest fetches, playlist estimation, usage ingestion, download tracking) must execute in Background so closing the popup does not corrupt or drop state.
5. **Trusted Types & SPA lifecycle on YouTube:** Content scripts injected into YouTube cannot assign raw HTML strings to `innerHTML` or inject inline `<script>` tags. Use `vanjs-core` (`van.tags`) inside Shadow DOM, check `ctx.isInvalid` after `await`s, and tear down observers/listeners via `ctx.onInvalidated`.
6. **`executeScript` closure serialization:** Helper functions extracted outside `scanFrameDom` in [`src/entrypoints/background/pageVideos/scanTabVideos.ts`](../src/entrypoints/background/pageVideos/scanTabVideos.ts) work in unit tests that call `scanFrameDom()` directly, but throw `ReferenceError` at runtime when Chrome/Firefox serializes only the function body into a tab frame.
7. **Content-script locale stripping:** [`wxt.config.ts`](../wxt.config.ts) (`stripLocaleMetadata`) strips `dashboard_*`, `settings_*`, `extName`, and `extDescription` keys from content-script bundles at build time. Do not reference those i18n keys from content scripts.
8. **Chromium vs. Firefox MV3 differences:** [`wxt.config.ts`](../wxt.config.ts) omits Chromium-only `favicon` and `webNavigation` permissions on Firefox and requires Gecko `128.0+` for declarative `world: "MAIN"`. Runtime code branches on `isFirefox()` ([`src/lib/browser.ts`](../src/lib/browser.ts)) to omit `extraHeaders`, fall back from `/_favicon/` to `originFaviconURL`, and read `details.documentUrl` / `originUrl` where `initiator` or `webNavigation.getFrame` are unavailable.

---

## 4. Where Boundaries Are Enforced

Static enforcement rules are indexed in the **Enforcement Table** in [`AGENTS.md`](../AGENTS.md) and implemented across:

- [`.dependency-cruiser.cjs`](../.dependency-cruiser.cjs) — default-deny layer allowlist, cross-entrypoint isolation, `content-scripts-lib-allowlist`, `isolated-main-world-generic-observer*`, and transitive reachability checks (`content-cannot-reach-heavy-deps-or-db`, `background-cannot-reach-ui`).
- [`.oxlintrc.json`](../.oxlintrc.json) — `no-restricted-globals` (blocking `chrome`/`browser` in React UI/hooks and Node globals in `src/`), `no-restricted-properties`, and symbol-level `no-restricted-imports`.
- [`tsconfig.app.json`](../tsconfig.app.json) & [`tsconfig.mainWorld.json`](../tsconfig.mainWorld.json) — type-level isolation (`chrome` + `vite/client` in extension code; `"types": []` in `MAIN`-world observer).
