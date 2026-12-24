# Extension lifecycle & Firefox parity

Extension lifecycle & Firefox parity ensures install and update events clear stale `local:<platform>:` media caches without wiping settings or IndexedDB, runs update storage migrations safely, schedules startup and local-midnight toolbar badge rollover via `chrome.alarms`, and produces a valid Firefox Manifest V3 bundle without Chromium-only permissions.

## Sub-features

- `lifecycle-cache-cleanup` clears only `local:youtube:*`, `local:twitch:*`, and `local:kick:*` media cache keys on `install` and `update`, preserving `sync:*` settings, `local:lastSeenVersion`, `local:codecSupport`, and IndexedDB.
- `lifecycle-welcome-tab` opens `welcome.html` on `install` (never on `update` or `chrome_update`). The page walks the user through pinning TubeSize and opening the dashboard, and follows their progress by itself. Firefox builds leave the page out because they show the toolbar icon by default.
- `lifecycle-migrations` removes legacy keys (such as `sync:qualityIds`) safely inside per-migration `try/catch` blocks on every extension `update`.
- `lifecycle-badge-rollover` attaches `onInstalled`, `onStartup`, and `chrome.alarms.onAlarm` (`tubesize-midnight-badge-rollover`) listeners in `setupBadgeRollover` to refresh the toolbar usage badge and reschedule the next local-midnight rollover.
- `lifecycle-firefox-build` strips Chromium-only `"favicon"` and `"webNavigation"` permissions, emits `background.scripts: ["background.js"]` and `browser_specific_settings.gecko` in `.output/firefox-mv3/manifest.json`, avoids `"extraHeaders"` in `webRequest` listeners, reads `originUrl`/`documentUrl` where `initiator` is absent (filtering `moz-extension://` across usage and download tracking), uses `element.openOrClosedShadowRoot` in `scanTabVideos`, falls back to direct origin `/favicon.ico` in popup `SiteIcon`, and renders a `<Globe />` placeholder in Dashboard `AllSitesTable` to avoid contacting closed-tab sites.

## How to get to it (user POV)

- Install or update TubeSize in Chrome/Edge or Firefox (`bun run build` and `bun run build:firefox`), open the popup/dashboard, and confirm existing usage history and settings stay intact while platform media caches refresh and the toolbar badge reflects today's usage.

## Driving it with bun run verify

Preconditions:

- Clean workspace dependencies installed (`bun install`).

- **Build both Chrome MV3 and Firefox MV3 targets.** Run `bun run build && bun run build:firefox`. Observable result: both `.output/chrome-mv3/manifest.json` and `.output/firefox-mv3/manifest.json` emit with exit code `0`.
- **Inspect Firefox MV3 manifest parity.** Run `bun -e 'const m=await Bun.file(".output/firefox-mv3/manifest.json").json(); console.log({ mv: m.manifest_version, permissions: m.permissions, optional_permissions: m.optional_permissions, host_permissions: m.host_permissions, background: m.background, gecko: m.browser_specific_settings?.gecko, scripts: m.content_scripts?.map(s => ({ world: s.world ?? "ISOLATED(default)", run_at: s.run_at, js: s.js })) })'`. Observable result: `mv: 3`, `permissions` equals `["activeTab", "alarms", "scripting", "storage", "webRequest"]` (no `"favicon"` or `"webNavigation"`), `optional_permissions` equals `["downloads"]`, `host_permissions` includes `"<all_urls>"`, `background` has `scripts: ["background.js"]`, `gecko.id` is `"tubesize@mohammedsayed.dev"`, `strict_min_version` is `"128.0"`, `data_collection_permissions.required` is `["none"]`, and `scripts` lists 3 content script entries (`content.js` at `document_idle` with implicit default `ISOLATED`, `genericObserver.js` with `world: "MAIN"` at `document_start`, and `usageBridge.js` at `document_start` with implicit default `ISOLATED`).
- **Verify Firefox MV3 runtime boot and smoke flows.** Run `bun run verify doctor --browser firefox` and `bun run verify smoke --browser firefox` (requires Playwright Firefox via `bunx playwright-core install firefox`). Observable result: `doctor` exits `0` with `Firefox MV3 event page RUNNING & popup clean (id: tubesize@mohammedsayed.dev)`, and `smoke` passes 5/5 flows (`firefox-boot-and-perms`, `usage-tracking` including 200 KB download + `blob:` skip + `"570K"` -> `"770K"` badge, `realtime-ws-and-worker`, `youtube-vod-content` toaster + quality menu, and `firefox-ui-pages` Dashboard + Popup) with `0 runtime issue(s)`.
- **Verify Chrome MV3 clean boot and post-boot state persistence.** Run `bun run verify doctor`, `bun run verify start --target popup --seed full --prev-version 3.0.0`, and `bun run verify state`. Observable result: `doctor` exits `0`, `Badge: "" rgba(102,126,234,255)`, `Local:` shows `"lastSeenVersion":"3.0.0"` and `"mediaCacheKeys":[]`, `DB: 14 days, 6 videos` is populated, and `Errors: 0`.
- **Verify the welcome tab.** Run `bun run verify smoke -g welcome`, then `bun run verify start --target welcome.html`, `bun run verify snapshot`, `bun run verify click --role button --name "Skip for now"`, and `bun run verify snapshot` (repeat with `--lang ar`). Observable result: the first snapshot shows `Pin TubeSize to your toolbar`, the second `You're all set` with the puzzle piece in the reminder. Pinning can't be automated; `src/tests/ui/welcome.test.tsx` covers the steps after it.
- **Verify media cache cleanup, migration, badge rollover, and Firefox usage-tracking unit tests.** Run `bun run test`. Observable result: `src/tests/lib/mediaCache.test.ts`, `src/tests/background/migrations.test.ts`, `src/tests/background/badgeRollover.test.ts`, and `src/tests/background/usage/` pass.
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- Firefox MV3 runtime execution (`scripts/verify/firefox/rdp.ts`, `browser.ts`, `smoke.ts`) launches Playwright Firefox with `-start-debugger-server` and installs `.output/firefox-mv3` via Firefox RDP `installTemporaryAddon`, watching `console-message` / `error-message` resources and inspecting `moz-extension://` targets (`_generated_background_page.html`, `dashboard.html`, `popup.html`) over RDP because Playwright's Juggler does not expose `moz-extension://` tabs to `page.goto()`. Install Playwright's Firefox binary (`bunx playwright-core install firefox`) if `doctor --browser firefox` exits `2`.
- In `.output/firefox-mv3/manifest.json` (and Chrome's manifest), `content_scripts[].world` is omitted (`undefined`, browser default `ISOLATED`) for `content.js` and `usageBridge.js`; only `genericObserver.js` sets `world: "MAIN"` explicitly.
- On `chrome.runtime.onInstalled`, Playwright freshly installed profiles fire `reason: "install"` at launch before `scripts/verify/server.ts` writes `--prev-version` or seeds IndexedDB; `clearMediaCache`, `runMigrations`, and `setupBadgeRollover` are unit-tested in `src/tests/lib/mediaCache.test.ts`, `src/tests/background/migrations.test.ts`, and `src/tests/background/badgeRollover.test.ts`, while the `onInstalled` `reason === "update"` hook wiring in `src/entrypoints/background/installCleanup.ts` is verified statically.
