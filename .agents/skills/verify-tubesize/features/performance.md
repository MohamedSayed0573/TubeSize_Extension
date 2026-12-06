# Performance & memory

Performance & memory verification measures TubeSize's real runtime responsiveness and resource footprint — including how long the toolbar popup takes to display size estimations on uncached vs cached videos, how long the Dashboard takes from navigation until IndexedDB data and charts render, how much V8 heap / Chromium RSS / storage the extension consumes, and the built MV3 bundle size.

## Sub-features

- `perf-popup-uncached` measures real toolbar popup latency (`openToSettledMs` and internal `popupNavToSettledMs`) on YouTube, Twitch, Kick, embedded-platform, and generic video tabs (when resolution renders `<N>p`) with media caches cleared before every run.
- `perf-popup-cached` warms the media cache once and measures repeat popup open latency for direct uncached-vs-cached comparison.
- `perf-dashboard-load` measures cold navigation (`about:blank` → `dashboard.html#/...`) until IndexedDB queries settle and Recharts bars or tables render, under both `full` (14-day) and `heavy` (90-day) datasets.
- `perf-memory-footprint` reports MV3 background service worker V8 heap (`Runtime.getHeapUsage`), active page JS heap, DOM node & event listener counts (`Performance.getMetrics`), `chrome.storage.local` + `sync` bytes, IndexedDB row counts (`siteUsage`, `watchHistory`, `videoMetaData`) and recorded usage total, and session Chromium process RSS.
- `perf-bundle-size` audits uncompressed `.output/chrome-mv3` and `.output/firefox-mv3` bundle totals, category breakdowns, largest emitted files, declared manifest `content_scripts` assets (`Injected:`), and optional `--check` size budget enforcement in decimal SI units.

## How to get to it (user POV)

- Click the TubeSize toolbar icon (`Alt+P`) on a freshly opened YouTube, Twitch, or Kick video (uncached) and again on a revisit (cached) to observe popup estimation latency.
- Click `Dashboard` in the popup header to observe time-to-data for daily/site charts and platform tables.
- Open Chrome's Task Manager (`Shift+Esc`) or `chrome://extensions` to inspect extension memory usage.

## Driving it with bun run verify

Preconditions:

- `bun run build && bun run build:firefox` completes with exit code `0` (required for full `perf bundle` and `perf all` output).
- `bun run verify doctor` exits `0` with a fresh `.output/chrome-mv3` build.

- **Measure built bundle sizes (no browser session required).** Run `bun run verify perf bundle --save .verify-evidence/performance/bundle.json`. Observable result: prints `chrome-mv3` and `firefox-mv3` (or `firefox-mv3: not built` if absent) total SI size, category totals (`background`, `contentScripts`, `chunks`, `assets`, etc.), largest files, and the `Injected:` line listing all `manifest.json` `content_scripts` assets, saving JSON to `.verify-evidence/performance/bundle.json` (pass `--json` to print pure JSON to `stdout`; when `--json` and `--save` are combined, the `Saved perf report → ...` confirmation goes to `stderr`; exits `2` if neither build exists).
- **Measure uncached vs cached popup size estimation latency.** Run `bun run verify start --target fixture:youtube-vod --seed empty`, `bun run verify perf popup --target fixture:youtube-vod --runs 3 --save .verify-evidence/performance/popup-yt-uncached.json`, `bun run verify perf popup --target fixture:youtube-vod --runs 3 --cached --save .verify-evidence/performance/popup-yt-cached.json`, and `bun run verify perf popup --target fixture:twitch-live --runs 3 --save .verify-evidence/performance/popup-twitch-live.json`. Observable result: each command exits `0` with no `[✗]` error lines and reports `min`/`median`/`p95`/`max` for `popupNavToSettledMs` (pure internal popup time), `openToSettledMs` (including `openPopup()` + CDP attach), `DOMContentLoaded`, and `First Contentful Paint`, plus final-run popup heap, DOM nodes, and remaining `Media cache keys`.
- **Measure cold Dashboard load latency (standard 14-day and heavy 90-day datasets).** Run `bun run verify perf dashboard --target daily --seed full --runs 3 --save .verify-evidence/performance/dashboard-daily-full.json`, `bun run verify perf dashboard --target daily --seed heavy --runs 3 --save .verify-evidence/performance/dashboard-daily-heavy.json`, and `bun run verify perf dashboard --target sites --runs 3` (reuses the `heavy` DB left by the previous step when `--seed` is omitted). Observable result: exits `0` and reports cold `navToDataReadyMs`, `wallToDataReadyMs`, `domContentLoadedMs`, `fcpMs`, and Dashboard JS heap / DOM node / event listener counts.
- **Measure extension memory and storage footprint.** Run `bun run verify perf memory --save .verify-evidence/performance/memory.json`. Observable result: exits `0` and reports `background.js` V8 heap (`usedHeapBytes` / `totalHeapBytes` / `embedderHeapUsedBytes`), active page heap/nodes/listeners, `chrome.storage.local` + `sync` bytes, IndexedDB counts (`siteUsageDays`, `videoMetaCount`, plus `watchHistoryDays` in JSON) & recorded total, and session Chromium `VmRSS` by process type.
- **Run the combined benchmark suite and verify zero cumulative errors.** Run `bun run verify perf all --runs 3 --save .verify-evidence/performance/all.json` and `bun run verify state`. Observable result: runs bundle measurement, YouTube VOD uncached/cached, Twitch Live uncached, Dashboard `daily`/`sites` (`--seed` defaults to `full`), and memory benchmarks in one pass; `state` reports `Errors: 0`.
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- `popupNavToSettledMs` (from `performance.now()` inside `popup.html`) is the cleanest indicator of extension code + parsing speed; `openToSettledMs` additionally includes Chromium's `chrome.action.openPopup()` window creation and Playwright's `connectOverCDP` polling (~50–200 ms).
- `fixture:*` targets fulfill network requests locally, so uncached popup timings reflect TubeSize's real manifest parsing, Zod validation, codec detection, storage I/O, and React rendering without internet RTT noise; live-network latency on public YouTube/Twitch/Kick adds upstream network RTT on top.
- `perf dashboard` rejects non-`/dashboard.html` targets (such as `popup`, `settings`, or `fixture:*`), and `perf popup` waits 10s for rendered `\d+p` resolution + byte units so non-video targets (and direct videos without a known `videoHeight` that render `"Video"`) time out. `--runs` defaults to `3` and is clamped at `20`. `--cached` warms and reuses bare `<platform>:*` keys in `chrome.storage.local` (`local:<platform>:` in `@wxt-dev/storage`) on cached platforms/types only (YouTube VOD/Live, Twitch VOD, Kick VOD; Twitch/Kick live and generic streams bypass `mediaCache`).
- Browser-backed `perf` subcommands (`popup`, `dashboard`, `memory`, `all`) do not print an `Errors: 0` line — they exit `0` silently when clean and print `[✗]` lines only on new runtime issues; run `bun run verify state` to print the cumulative `Errors: 0` count.
- `perf memory` reads `chrome.storage.local` + `sync` (excluding `chrome.storage.session`) and `siteUsage` / `watchHistory` / `videoMetaData` (excluding `downloadCheckpoints`); `chromiumProcesses` `VmRSS` reads Linux `/proc/<pid>/status` and is `null` on macOS/Windows, while V8 heap metrics and `chrome.storage` bytes work cross-platform via CDP and Chrome APIs.
- Always run `bun run build && bun run build:firefox` before `perf bundle` or `perf all` so both `.output/chrome-mv3` and `.output/firefox-mv3` reflect current code.
