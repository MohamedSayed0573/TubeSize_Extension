# TubeSize Agent Instructions

## Domain Glossary

Canonical domain terms live in [`GLOSSARY.md`](./GLOSSARY.md). Do not inline it into prompts—read it on demand.

**Read `GLOSSARY.md` before:**

- Designing or planning features/refactors (`/architect`, `/arena`, `/poteto-mode` Feature / Refactoring / Multi-phase plan)
- Adding or changing types, storage keys, IndexedDB tables, messaging payloads, estimators, or domain helpers (`src/types/`, `src/db.ts`, `src/messaging.ts`, `src/entrypoints/background/estimateMedia.ts`, `src/entrypoints/background/platforms/`, `src/shared/domain/mediaEstimate.ts`, `src/shared/extension/settings.ts`, `src/shared/extension/mediaCache.ts`, `src/shared/domain/domain.ts`)
- Reviewing diffs or checking blast radius (`/interrogate`, `/blast-radius`) for semantic mismatches (e.g., `origin` vs. `siteKey`, nominal `resolution` vs. `videoHeight`, decimal SI vs. binary IEC units)
- Writing user-facing docs, PR descriptions, or new i18n copy

**Skip reading `GLOSSARY.md` for:**

- Isolated styling, mechanical formatting/linting, dependency bumps, or localized edits where the surrounding types are already unambiguous.

When a change introduces, renames, or retires a domain concept, update `GLOSSARY.md` in the same PR.

## Non-Obvious Invariants

- **Single check command:** Run `bun run all` before opening or updating a PR. CI runs `all:ci`, which also builds for Firefox. `package.json` holds the list of checks; do not copy it into docs.
- **Development-only tools:** `bun run build:dev` (and `bun run dev`) adds a dashboard button that replaces all usage with 90 days of sample data. Put anything like it behind `DEV_TOOLS_ENABLED` (`src/shared/extension/devTools.ts`) and check that a `bun run build` output contains none of it. The `zip` scripts always turn the flag off.
- **Randomized test order:** `bun run test` is `bun test --randomize` so cross-file state leaks fail locally the way they can on CI (Bun picks file order from the filesystem, which differs between checkouts). A failing run prints `--seed=<n>`; rerun `bun test --seed=<n>` to reproduce. Fix the leak — reset the stub or state in `src/tests/setup.ts` — rather than dropping `--randomize`.
- **Use established packages — don't hand-roll plumbing:** Before writing non-trivial test harnesses, parsers, validators, or DOM/storage/query helpers, check `package.json` and use the canonical library (`src/tests/render.tsx` / `@testing-library/react` + `@testing-library/user-event` + `@testing-library/jest-dom` for React UI & hook tests, `@testing-library/dom` `waitFor` for async DOM waits, `src/tests/happyDom.ts` via `@happy-dom/global-registrator` for test DOM globals, `zod`, `cheerio`, `m3u8-parser`, `tldts-icann`, `@wxt-dev/storage`, `@/messaging`, `filesize`, `pretty-ms`). When a standard package already solves an infrastructure or testing problem cleanly (especially `devDependencies`), install and use it rather than hand-rolling boilerplate — **except** inside injected content scripts, which must stay minimal and vanilla DOM.
- **Lightweight vanilla-DOM content scripts:** Everything injected into user pages (`src/entrypoints/content/**`, `src/entrypoints/genericObserver.content/**`, `src/entrypoints/usageBridge.content.ts`) must stay minimal and vanilla DOM — use `vanjs-core` (`van.tags`, pure `createElement`/text nodes, Trusted-Types-safe) for DOM construction in `src/entrypoints/content/**`, and keep `genericObserver.content/**` and `usageBridge.content.ts` zero-dependency. No React/JSX, UI libraries (`lucide-react`, `@base-ui/react`, Tailwind), `db`/parsers, or global side-effect `.css` imports (use `?inline` inside Shadow DOM, and offload heavy work to `background` via `@/messaging`). Enforced by `.dependency-cruiser.cjs` and `.oxlintrc.json`. Never add new `*.content.ts` entrypoints or relax content-script rules without explicit user approval.
- **`MAIN` vs `ISOLATED` content worlds & tsconfig scopes:** `src/entrypoints/genericObserver.content/index.ts` mounts `src/entrypoints/genericObserver.content/observer.ts` in the page `MAIN` world (no `chrome.*`, zero platform URL imports, checked by `tsconfig.mainWorld.json`) and dispatches bytes-only, synchronous `TUBESIZE_SITE_USAGE` window `CustomEvent`s (`{ downloaded, uploaded }`) to `src/entrypoints/usageBridge.content.ts` in the `ISOLATED` world, which validates and forwards them via `addUsage` to the background (where `src/entrypoints/background/usage/ingestion.ts` derives `Origin`, `WatchHistory`, and single-flight `VideoMetadata` solely from trusted `sender.tab.url` and `sender.url`). Browser extension code is checked by `tsconfig.app.json` (`vite/client` and `chrome` only, blocking `bun` globals), while `.oxlintrc.json` (`no-restricted-globals`) and `.dependency-cruiser.cjs` enforce against Node/Bun APIs in `src/` (since `wxt`/`vite` types transitively reference `@types/node`), and `tsconfig.scripts.json` scopes `scripts/`, `src/tests/`, and `wxt.config.ts`.
  <<<<<<< HEAD
- **`Content-Length` deduplication:** `src/entrypoints/background/usage/webRequest.ts` (`webRequest.onCompleted`) counts only responses with a finite positive `Content-Length` header; `src/entrypoints/genericObserver.content/` (`hasPositiveContentLength`) counts only responses missing a finite positive `Content-Length` header across `fetch`, `XMLHttpRequest`, and re-hosted `blob:` `Worker`s so neither double-counts bytes. Page code reads a compressed response after it is unpacked, so `downloadSizes.ts` counts it once it has ended, at the size in the browser's Resource Timing record. It falls back to the unpacked size when the browser hides that record (on Chromium, a response from another site without `Timing-Allow-Origin`). No page code requests the HTML file of a page or iframe, so `usageBridge.content.ts` reports its size, and `src/entrypoints/background/usage/pageDownloads.ts` counts it only if its response had no `Content-Length`. In Firefox the report can arrive before the response.
  ||||||| e5500aca
- **`Content-Length` deduplication:** `src/entrypoints/background/usage/webRequest.ts` (`webRequest.onCompleted`) counts only responses with a finite positive `Content-Length` header; `src/entrypoints/genericObserver.content/` (`hasPositiveContentLength`) counts only responses missing a finite positive `Content-Length` header across `fetch`, `XMLHttpRequest`, and re-hosted `blob:` `Worker`s so neither double-counts bytes. No page code requests the HTML file of a page or iframe, so `usageBridge.content.ts` reports its size, and `src/entrypoints/background/usage/pageDownloads.ts` counts it only if its response had no `Content-Length`. In Firefox the report can arrive before the response.
  \=======
- **`Content-Length` deduplication:** `src/entrypoints/background/usage/webRequest.ts` (`webRequest.onCompleted`) counts only responses with a finite positive `Content-Length` header; `src/entrypoints/genericObserver.content/` (`hasPositiveContentLength`) counts only responses missing a finite positive `Content-Length` header across `fetch`, `XMLHttpRequest`, and re-hosted `blob:` `Worker`s so neither double-counts bytes. No page code requests the HTML file of a page or iframe, so `usageBridge.content.ts` reports its size, and `src/entrypoints/background/usage/pageDownloads.ts` counts it only if its response had no `Content-Length`. In Firefox the report can arrive before the response. A compressed page that a service worker passes on is not counted, because browsers give only its unpacked size.

> > > > > > > fix/count-web-pages

- **Each upload has one owner:** Chromium never shows a request's `Content-Length` to `webRequest` (not even with `extraHeaders`), so on Chromium `src/entrypoints/genericObserver.content/` measures upload bodies in the page (`countUploads`). Pass the page's request arguments on untouched: replacing a streamed body to count it made Firefox send empty uploads. Firefox does show the header, so there `src/entrypoints/background/usage/uploads.ts` counts uploads and the page counts none. Never read `requestBody` in `webRequest`: it copies what people send, passwords included, into the extension. Reasons and rejected options: `docs/adr/0002-uploads-counted-per-browser.md`.
- **Firefox MV3 differences:** `wxt.config.ts` omits the Chromium-only `favicon` and `webNavigation` permissions and sets `browser_specific_settings.gecko` (`strict_min_version: "128.0"`). Runtime code branches on `isFirefox()` (`src/shared/extension/browser.ts`) to omit `extraHeaders` in `webRequest`, fall back from `/_favicon/` to `originFaviconURL`, and read `originUrl`/`documentUrl` where `initiator` is absent (including reading `details.documentUrl` on Firefox instead of calling `chrome.webNavigation.getFrame`).

## Enforcement Table

<!-- prettier-ignore-start -->

| Rule | Enforced By |
| --- | --- |
| Use `src/tests/render.tsx` (`@testing-library/react`) instead of `createRoot` / `react` `act` in tests | `.dependency-cruiser.cjs` (`no-react-dom-client-in-tests`), `.oxlintrc.json` (`no-restricted-imports` on `src/tests/**`) |
| Use `waitFor` from `./render` or `@testing-library/dom` instead of hand-rolled `waitFor*` polling loops | `.oxlintrc.json` (`no-restricted-syntax` on `src/tests/**`) |
| Use `src/tests/happyDom.ts` (`@happy-dom/global-registrator`) instead of importing `happy-dom` in tests | `.dependency-cruiser.cjs` (`no-happy-dom-in-tests`) |
| Assert a logged error by its message (`toHaveBeenCalledWith`), never by how often `console` was called | `.oxlintrc.json` (`no-restricted-syntax` on `src/tests/**`) |
| Get the current day from `useCurrentDateKey` in pages and components, and pass it on as `today` | `.oxlintrc.json` (`no-restricted-imports`, `no-restricted-syntax` on `src/pages/**`, `src/components/**`), required `today` parameters |
| Keep test folders isolated — do not cross-import from other `src/tests/` subfolders (use root `render`, `fetchStub`, `fakeWebRequest`, or sibling `./helpers`) | `.dependency-cruiser.cjs` (`no-cross-folder-test-imports`) |
| Use `@wxt-dev/storage` and `@/messaging` instead of raw `chrome.storage` / `runtime` / `tabs` messaging | `.dependency-cruiser.cjs` (`no-direct-webext-core-messaging`, `no-messaging-in-ui`), `.oxlintrc.json` (`no-restricted-imports`, `no-restricted-properties`, `no-restricted-syntax`) |
| Avoid `useEffect` in UI pages/components (`useLiveDbQuery`, TanStack Query, or `src/hooks/`) | `.oxlintrc.json` (`no-restricted-imports` on `src/pages/**`, `src/components/**`, `bun/react-no-namespace-hooks`) |
| Keep React UI and hooks free of direct `chrome`/`browser` API calls; route browser APIs through `src/shared/` (`@shared/extension/browser`, `@shared/extension/optionalPermissions`) or `@/messaging` | `.oxlintrc.json` (`no-restricted-globals` on `src/pages/**`, `src/components/**`, `src/hooks/**`) |
| Avoid manual React memoization (`useMemo`, `useCallback`, `memo`); React Compiler handles memoization automatically | `.oxlintrc.json` (`no-restricted-imports`, `no-restricted-properties` on `src/**`, `bun/react-no-namespace-hooks`) |
| Construct TanStack `QueryClient` via `createAppQueryClient()` (`networkMode: "always"` for offline local browser APIs) | `src/ui/queryClient.ts`, `.oxlintrc.json` (`no-restricted-syntax` on `src/**`, `src/tests/**`), `src/tests/ui/settingsSwitches.test.tsx`, `src/tests/ui/useChangelogNotice.test.tsx` |
| Keep content scripts minimal and vanilla DOM | `.dependency-cruiser.cjs` (`no-heavy-deps-in-content-scripts`, `no-ui-or-db-in-content-scripts`), `.oxlintrc.json` (`src/entrypoints/content/**`, `*.content.*`) |
| Keep `src/entrypoints/content/index.ts` platform-agnostic; register platform features in `platformHooks.ts` (`CONTENT_PLATFORM_HOOKS`) | `.dependency-cruiser.cjs` (`thin-content-index-bootstrap`), `.oxlintrc.json` (`no-restricted-imports` on `src/entrypoints/content/index.ts`) |
| Keep Popup-only view preferences (`PopupPreferences` in `src/ui/popupPrefs.ts`, consumed via `usePopupPrefs`) isolated from `SettingsMap` and content scripts; in-page views always include audio | `src/ui/popupPrefs.ts`, `selectHoverPreviewFormats` signature (`src/shared/domain/mediaEstimate.ts`), `.dependency-cruiser.cjs` (`no-ui-or-db-in-content-scripts`, `content-cannot-reach-heavy-deps-or-db`) |
| Keep `MAIN`-world observer isolated and browser code free of Node/Bun APIs | `tsconfig.mainWorld.json`, `tsconfig.app.json`, `.dependency-cruiser.cjs` (`isolated-main-world-generic-observer*`, `no-node-builtins-in-src`, `no-bun-builtins-in-src`), `.oxlintrc.json` (`no-restricted-globals`) |
| Prefer an established package over hand-rolling general-purpose infrastructure (outside content scripts) | Judgment / PR review — promote any repeated pattern to a lint rule or shared helper |
| Route estimator fetches through `src/entrypoints/background/media/mediaFetch.ts` (`fetchText`, `fetchJson`, `fetchBoundedText`, `probeContentLength`) so retries, per-attempt timeouts, and `MediaEstimateError` classification stay encapsulated | `src/entrypoints/background/media/mediaFetch.ts` (`request` / `classifyFetchFailure` private), `src/tests/lib/mediaFetch.test.ts` |
| Use Effect only for size estimation: fail with `failWith`, wrap code that throws in `attempt` / `attemptPromise`, and call `Effect.runPromise` only where a caller needs a Promise | `.dependency-cruiser.cjs` (`effect-in-size-estimation-only`), `src/entrypoints/background/media/mediaEffect.ts` |
| Keep EN/AR locale catalogs in parity, free of unused/orphaned keys, `placeholders` blocks, and Arabic descriptions on keys shared with English | `src/tests/meta/i18n.test.ts` |
| Keep `.oxlintrc.json` override globs, plugin `entryPoint`, and `AGENTS.md` / `GLOSSARY.md` file paths valid, and their tables unaligned so parallel PRs do not conflict | `src/tests/meta/repoReferences.test.ts` |
| Enforce whole-module, layer, content-script `src/shared/`, barrel-encapsulation, and transitive import boundaries in `.dependency-cruiser.cjs` (reserve `.oxlintrc.json` `no-restricted-imports` for symbol-level `importNames`) | `.dependency-cruiser.cjs` (`allowed` default-deny layer matrix, `content-scripts-shared-allowlist`, `encapsulate-feature-subfolders-*`) |
| Only the background writes usage to IndexedDB or imports `src/badge.ts`; other contexts send a message (`src/shared/domain/usageClient.ts`) | `.dependency-cruiser.cjs` (`badge-background-only`, `no-runtime-db-in-ui`), `.oxlintrc.json` (`no-restricted-imports` on `src/shared/**` allows only `get*` functions and types from `@/db`) |
| Define IndexedDB name, schema version, and stores once in `src/shared/domain/dbSchema.ts` (`DB_STORES`, `DB_SCHEMA_VERSION`, `DB_IDB_VERSION`) | `src/db.ts`, `scripts/verify/seed.ts`, `scripts/verify/firefox/browser.ts` |
| Only bump `DB_SCHEMA_VERSION` once per shipped release (edit unreleased versions in place) and only add `src/entrypoints/background/migrations.ts` entries targeting a shipped `extension-v*` release tag | `src/tests/meta/migrations.test.ts`, `src/entrypoints/background/migrations.ts`, `src/shared/domain/dbSchema.ts` |
| Derive media cache key prefixes via `MEDIA_CACHE_PREFIXES`, `readMediaCacheKeys`, and `clearMediaCacheKeys` in `scripts/verify/browser/launch.ts` | `scripts/verify/browser/index.ts`, `scripts/verify/server.ts`, `scripts/verify/perf.ts` |
| Launch `scripts/verify/` browsers via `withManagedSession` (`ManagedSessionContext`) or Playwright Test `WorkerInfo` fixtures, and check UI readiness via `inspectUiReadiness` | `scripts/verify/browser/launch.ts` (unforgeable `ManagedSessionContext` brand + `WorkerInfo`), `scripts/verify/browser/readiness.ts`, `scripts/verify/firefox/browser.ts`, `playwright.config.ts`, `tsconfig.scripts.json` |
| Keep no unused files or exports in `src/components/ui/` (check unused props and variants in review) | `knip.json` |

<!-- prettier-ignore-end -->

## Learning more about Effect

This repository uses the Effect Typescript library.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md`
**completely**, and follow the links in the file when required.

If you need to learn more about particular Effect apis and concepts that the
guide doesn't cover, search through the source code in `node_modules/effect/src`.

In tests, use `bun test` with `effect/testing`: wrap the test body in `effectTest` (`src/tests/effectTest.ts`), which gives it a `TestClock`. Do not add `@effect/vitest`, which the guide recommends but which needs Vitest.

## Runtime Verification

For UI, settings, dashboard, routing, i18n/RTL, storage, or IndexedDB changes, follow [`.agents/skills/verify-tubesize/SKILL.md`](./.agents/skills/verify-tubesize/SKILL.md).

Do not run `bun run verify live` automatically unless the user asks (~150 MB of live internet traffic); ask the user first if live-internet verification would help.

## PR Screenshots

A PR that changes what the user sees (popup, dashboard, settings, or anything added to a web page) has **before and after screenshots** under `## Evidence` from the moment it opens. A new screen needs only the after.

- Take both from the built extension with `bun run verify screenshot`: the before from the PR's base, with the same page, size and data as the after.
- Reference the files in the body as Markdown images with the paths `./before.png` and `./after.png`, then add `--attach ./before.png --attach ./after.png` to `gh pr create`, or to `gh pr edit --body-file`. It uploads them and fixes the links.
- When a later commit changes the same UI, replace the after.

## PR Videos

Make every video or demo with the CLI: write a story file for the change and run `bun run verify record <story>`. Follow [`.agents/skills/pr-video/SKILL.md`](./.agents/skills/pr-video/SKILL.md) when asked for a video, or when a commit changes UI that a PR's video already shows.

## Agent skills

### Issue tracker

Issues and specs live as local markdown files under `.scratch/<feature-slug>/` (not GitHub Issues). See `docs/agents/issue-tracker.md`.

### Triage labels

Default five-role vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one root `GLOSSARY.md` plus `docs/adr/`. See `docs/agents/domain.md`.
