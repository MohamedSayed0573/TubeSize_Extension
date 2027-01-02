---
name: verify-tubesize
description: "Verify TubeSize (MV3 Chromium/Firefox browser extension) at runtime by launching the built extension in an isolated headless Chromium instance via Playwright, seeding IndexedDB/storage, driving real user flows across all-sites usage tracking (including pause/resume), toolbar badge, in-page usage warning toaster, YouTube/Twitch/Kick quality menu injection, YouTube thumbnail hover previews, YouTube/Twitch/Kick size estimation (via real toolbar popup), settings, dashboard, routing, i18n/RTL, storage/IndexedDB, and Firefox MV3 parity, auditing errors, and capturing inspectable proof artifacts. Use whenever verifying any user-facing TubeSize behavior or build/extension change in this repo."
---

# Verify TubeSize

TubeSize is a WXT + React + Dexie Manifest V3 browser extension targeting Chromium (`@playwright/test` `--load-extension` + CDP popup attachment) and Firefox (`bun run build:firefox` + Playwright Firefox with RDP `installTemporaryAddon`).

A green `tsc` / `bun test` / `wxt build` proves code compiles — it does **not** prove the built extension loads, injects content scripts, counts network bytes, displays the badge/toaster/quality menu, opens the toolbar popup against an active tab, or persists state at runtime. Use this skill and the feature map in [features/README.md](./features/README.md) to prove user-facing behavior before claiming work is done.

## Launch

Build the extension (or pass `--build` to `bun run verify start`):

```bash
bun run build
```

Start an isolated Playwright browser session with `.output/chrome-mv3` loaded:

```bash
bun run verify start [--target daily|popup|settings|fixture:*|...] [--seed full|empty] [--lang en|ar] [--prev-version <semver>] [--build]
```

What `start` does:

- Discovers Chromium via `CHROME_PATH`, Playwright's built-in `chromium.executablePath()`, an older Playwright Chromium already on disk, or system `chromium`. Google Chrome is not used, because it ignores `--load-extension`.
- Launches `chromium.launchPersistentContext` (`channel: "chromium"`, `headless: true` for Playwright Chromium, or `--headless=new` for custom `CHROME_PATH`) with an ephemeral profile (`ts-verify-*` under a short safe `TMPDIR`), `--remote-debugging-port` on an ephemeral port (for real toolbar popup attachment via `chrome.action.openPopup()`), `acceptDownloads: true`, and `--disable-extensions-except=.output/chrome-mv3 --load-extension=.output/chrome-mv3`.
- **Readiness criteria:** waits for the MV3 background service worker (`chrome-extension://<extId>/background.js`) to come online, seeds IndexedDB via the service worker (`full` = 14 deterministic days + 6 video metadata records, or `empty`), sets `chrome.storage.sync.language` (and optional `lastSeenVersion` when `--prev-version` is passed), opens the initial target, and waits until content renders with no `[data-slot="skeleton"]`, `.animate-spin`, or `[role="progressbar"]` elements and `document.fonts.ready` settles.
- **Welcome tab:** every session is a fresh install, which opens `welcome.html` in front. The launcher waits for that tab and closes it, so sessions start on their own page. Use `goto welcome.html` to reach it.
- **Network-boundary fixtures (`fixture:*`):** `fixture:usage-site` and `fixture:realtime-call` are served locally by `scripts/verify/server.ts` over real HTTP and WebSocket (`/__fixture__/*`); platform targets (`fixture:youtube-*`, `fixture:twitch-*`, `fixture:kick-*`, `fixture:google-drive`) install Playwright `context.route(...)` handlers so 100% of TubeSize's real built MV3 content scripts, background service worker parsers, IndexedDB writers, badge updater, quality menu injector, toaster, and popup execute offline without bot checks or external network flakiness. Routes are removed again on the next live (`http`/`https`) `goto`, so a later live-site check never receives fixture HTML.
- **Isolation & restarts:** Uses an ephemeral profile and ephemeral localhost ports (`127.0.0.1:0`), never touching the user's personal browser. One active session runs at a time; calling `start` (or `start --build` after code edits) cleanly stops any prior session first — no separate `bun run verify stop` is needed. Note that `--target popup` opens `popup.html` as a browser tab; to inspect the real 240px toolbar popup bound to an active tab, start on that tab/fixture and run `bun run verify popup open`.
- **External-site console noise filtering:** Interactive sessions automatically ignore unrelated third-party `console.error` / `pageerror` noise on live external `http(s)://` sites while still failing strictly (`exit 1`) on extension pages (`chrome-extension://<extId>/*`), popup, MV3 service worker, extension network errors, content-script stacks/locations (`chrome-extension://<extId>/`), and all `fixture:*` pages.

## Doctor & Smoke

Run `doctor` first whenever starting a verification session or whenever anything looks off:

```bash
bun run verify doctor [--browser chrome|firefox]
```

`doctor` is read-only and checks:

1. `bun` runtime version.
2. `chromium` (or `firefox` with `--browser firefox`) executable path.
3. `.output/chrome-mv3/manifest.json` (or `.output/firefox-mv3/manifest.json`) presence and freshness (warns if `src/` is newer than the build).
4. Fresh MV3 boot: launches isolated Chromium (or Firefox via RDP `installTemporaryAddon`), confirms the MV3 background script comes online, opens `popup.html#/`, asserts zero runtime errors or error boundary, then tears down cleanly.

Run `smoke` for a fast automated end-to-end check across TubeSize's core runtime flows (also enforced in CI):

```bash
bun run verify smoke [--browser chrome|firefox] [--build] [-g|--grep <pattern>] [--timeout <ms>] [--json]
```

`smoke` launches a single isolated Chromium session against `.output/chrome-mv3` (11 deterministic flows; pass `-g <pattern>` / `--grep <pattern>` to run a single flow while iterating), or with `--browser firefox` launches isolated headless Firefox via Playwright + RDP `installTemporaryAddon` against `.output/firefox-mv3` (5 deterministic flows covering MV3 permissions parity, multi-path downloads and uploads each counted to the byte as the right direction, with file and `blob:` downloads left uncounted while the optional `downloads` permission is not granted, `WebSocket` + module `blob:` `Worker`, YouTube Shadow DOM toaster + quality menu, and Dashboard/Popup UI rendering). The 11 Chromium flows are:

1. `welcome` — the install opened `welcome.html` (checked at launch); `Skip for now` leads to the `You're all set` screen.
2. `usage-tracking` — multi-path byte accounting (`webRequest` fixed `Content-Length`, chunked `fetch`/`XHR`/`blob:` `Worker`, `HEAD` exclusion, and file + `blob:` downloads left uncounted while the optional `downloads` permission is not granted) + toolbar badge, with nothing counted as uploaded. Compressed `fetch`, `XHR` and `blob:` `Worker` responses count at their downloaded size, and a `fetch` or `XHR` download stopped halfway counts what had arrived. Then every upload path (`fetch`, `Request`, `XMLHttpRequest`, `sendBeacon`, `blob:` `Worker`, and a multipart file form) grows only the uploaded side, by the exact bytes the fixture server received, with aborted requests and `GET` bodies left out. The HTML files of pages and iframes count once, with or without a `Content-Length`.
3. `realtime-call` — bidirectional `WebSocket` text/binary frames, `type: "module"` `blob:` `Worker` (with immediate `URL.revokeObjectURL`, chunked `fetch`, and `WebSocket`), and a local loopback `RTCPeerConnection` call (DataChannel + animated canvas RTP video) without double counting, checking downloaded and uploaded bytes separately.
4. `youtube-vod` — in-page usage warning toaster trigger & `OK` dismissal, `.ytp-quality-menu` size badge injection (skipping `Auto` and `1080p Premium`), and real toolbar popup estimation.
5. `youtube-hover-preview` — inline YouTube feed hover-preview badge injection across VOD/Shorts cards.
6. `twitch-and-kick-live` — Twitch and Kick player quality menu `/hour` badge injection (skipping `Auto` and untracked `160p`) and real toolbar popup estimation across both live streams (`1080p`/`720p`/`480p` SI rates).
7. `twitch-client-id-cache` — Twitch GQL client-ID discovery and storage cache reuse.
8. `twitch-and-kick-vod-titles` — Twitch and Kick VOD title resolution and caching.
9. `embedded-and-generic-video` — embedded YouTube iframe estimation and `watchHistory` attribution, generic HLS MSE master/variant grouping, generic DASH in Shadow DOM with separate audio, direct MP4 `HEAD` probe, and multi-video `< 1 / N >` switcher in page order.
10. `settings-and-rtl` — `advancedView` toggle + Arabic (`العربية`) RTL persistence across reload.
11. `dashboard-lifecycle` — 14-day seed, JSON export, Clear All Usage Data (confirm + badge reset), and JSON import restore.

Run `live` to validate TubeSize features against real, public, unauthenticated websites over the live internet (kept separate from offline `smoke` and CI):

```bash
bun run verify live [youtube|youtube-vod|youtube-live|youtube-quality-menu|youtube-playlist|youtube-hover|generic-hls|generic-dash|generic-direct|usage-webrtc...] [--url <https://...>] [--build] [--timeout <ms>] [--json] [--max-data <mb>]
```

> **Bandwidth & opt-in rule:** Do **not** run `bun run verify live` automatically unless the user explicitly asks — a full run consumes ~150 MB of live internet traffic (mostly HLS/DASH segment buffering) and depends on external public sites. When live-internet verification would be helpful, ask the user first whether they want to run it (or run a single named check). `bun run verify live youtube` runs every `youtube-*` check for about 10 MB, because those checks make YouTube's video hosts unreachable. A YouTube-only run stops at 60 MB unless `--max-data` says otherwise. The reported download is what the browser received, about 10% below real traffic.

`live` launches a single isolated Chromium session against `.output/chrome-mv3` with no route mocks, audits extension runtime issues (service worker, extension network, and popup), and reports `2` (inconclusive) honestly if an upstream site is unreachable or gated by an anti-bot challenge. The runner (`scripts/verify/live/runner.ts`) is feature-agnostic and **extensible beyond the current checks**: new live checks for other TubeSize features (such as browser file download usage tracking or content-script behaviors) can be added as one file per check in `scripts/verify/live/checks/`, named after the check (`youtube-hover` is `youtubeHover.ts`), implementing `LiveCheck` (`scripts/verify/live/types.ts`), and registering in `scripts/verify/live/index.ts`. Code that several checks share goes in `scripts/verify/live/helpers/`. Currently registered checks:

- `youtubeVod.ts`, `youtubeLive.ts` — YouTube extractor checks: `youtube-vod` (Big Buck Bunny) and `youtube-live` (a 24/7 channel resolved at run time) against the watch page's own player response. When ground truth shows the media is playable, a popup error that claims otherwise (`stream_offline`, `unavailable`, `sign_in_required`, `geo_blocked`) is a failure, not inconclusive. YouTube bot-gates GitHub-hosted runners, so there `youtube-vod` can only prove that the extractor still parses the gated page (`sign_in_required`), not that sizes are right; run it locally for sizes.
- `youtubeQualityMenu.ts`, `youtubePlaylist.ts`, `youtubeHover.ts` — what TubeSize adds to YouTube's own pages: `youtube-quality-menu` (sizes in the player's quality menu, on a loaded video and after clicking through to another), `youtube-playlist` (summary card, video count, and totals on a 3-video playlist), and `youtube-hover` (preview over thumbnails and titles in search, on a channel, and in the sidebar). These features fail silently when YouTube renames an element, so the checks find YouTube's elements by role, link, and text. Never reuse TubeSize's own selectors there, or a rename would break the check instead of failing it.
- `genericHls.ts`, `genericDash.ts`, `genericDirect.ts` — 3 curated unauthenticated video sites (`hlsjs.video-dev.org/demo/`, `reference.dashif.org/.../dash-if-reference-player/index.html`, and `w3.org/2010/05/video/mediaevents.html`), cross-checking popup sizes and rates against independent ground truth (observed `.m3u8` and `.mpd` manifests, and independent HTTP `Content-Length` probes within 3% tolerance).
- `usageWebrtc.ts` — `usage-webrtc` launches synthetic camera/audio streams against VDO.Ninja across a publisher tab (`https://vdo.ninja`) and a viewer embedded in a stand-in page (`https://viewer.mock.invalid`) over live WebSocket signaling + WebRTC RTP transport. The two sites keep their usage apart, so swapped directions fail. Window start and end are aligned to IndexedDB flush boundaries. What TubeSize counts as uploaded for the publisher and as downloaded for the viewer must each match that tab's `RTCTransport` within ±15% (`[0.85, 1.15]`), and the toolbar badge must update.

Exit codes across all `verify` commands:

- `0` — Verified / passed.
- `1` — Failed (runtime error, error boundary, or failed action).
- `2` — **Inconclusive** (missing Chromium, missing `.output/chrome-mv3`, or no active session). Report `inconclusive` honestly; never fake confidence.

## Drive

Read [features/README.md](./features/README.md) first, then follow the matching feature recipe.

### Static & Unit Checks (from `package.json`)

```bash
bun run all
```

### Interactive Playwright Commands

```bash
bun run verify status                                         # Check active session URL, surface, dir, and error count
bun run verify goto <target>                                  # Navigate main tab & close popup (to toggle Settings without leaving a video tab, use 'popup open' -> click "Settings" -> click "Back")
bun run verify popup [open|close]                             # Open or close the real toolbar popup targeting the active tab
bun run verify snapshot [path.aria.txt] [--selector <css>] [--frame <target>] [--quiet]  # Print/save ARIA tree (supports child iframe targeting)
bun run verify frames [--json]                                # List all frames, child iframes, and <video>/<audio> states
bun run verify media <play|pause|mute|unmute|seek> [--frame <target>] [--nth <n>] [--time <sec>] [--muted]
bun run verify network [--filter <substr>] [--type <type>] [--include-blobs] [--manifests] [--clear] [--limit <n>] [--json]  # Audit wire bytes vs TubeSize DB
bun run verify click --role button --name "Settings"          # Also supports --label, --text, --selector, --frame <index|url>, --exact, --nth <n>
bun run verify hover [locator]                                # Hover an element (tooltips, chart bars)
bun run verify fill --role textbox --name "Search" --value "Python"
bun run verify press ArrowRight --repeat 5                    # Press a key N times (default 1)
bun run verify wait [--ms <n>] [locator] [--gone]             # Wait N ms and/or wait for element visible (or hidden with --gone)
bun run verify upload <file> --role button --name "Import JSON"       # Trigger file chooser & upload local file
bun run verify download [out.json] --role button --name "Export To JSON" # Trigger download & save to disk
bun run verify reload                                         # Reload active surface and wait for UI settle
bun run verify seed <full|heavy|empty> [--lang en|ar]         # Re-seed IndexedDB (full=14d, heavy=90d, empty=0d) / language
bun run verify state [--json]                                 # URL, surface, badge, dir, IndexedDB, chrome.storage, errors
bun run verify perf <bundle|popup|dashboard|memory|all> [opts] # Measure bundle size, popup latency, dashboard load, and memory in a temporary session (--target, --runs, --cached, --seed, --json, --save, --compare, --reuse-session)
bun run verify record <story> [opts]                      # Record a captioned MP4 demo of the built extension (see the pr-video skill)
bun run verify screenshot [path.png] [--full-page | locator]  # Capture 2x PNG of viewport, full scrollable page (--full-page), or auto-scrolled element/frame (--selector/--role/--frame)
```

### Fixture Targets

- **Usage tracking:** `fixture:usage-site`, `fixture:realtime-call`
- **YouTube:** `fixture:youtube-vod`, `fixture:youtube-shorts`, `fixture:youtube-live`, `fixture:youtube-home`
- **Twitch:** `fixture:twitch-live`, `fixture:twitch-live-ads`, `fixture:twitch-vod`, `fixture:twitch-directory`
- **Kick:** `fixture:kick-live`, `fixture:kick-vod`, `fixture:kick-browse`
- **Embedded & generic videos:** `fixture:embed-youtube`, `fixture:generic-hls`, `fixture:generic-dash`, `fixture:generic-direct`, `fixture:multi-video`
- **Subdomains:** `fixture:google-drive`

### Stable Handles in This Repo

- Popup header actions: `button "Settings"`, `button "Dashboard"`
- Popup tracking status bar: `button "Pause usage tracking"` / `button "Resume usage tracking"` (`Tracking active` / `Tracking paused`)
- Footer links: popup and Settings use the compact footer (`link "Github Icon GitHub"`, `link "Support Me"`, `link "Rate TubeSize"`); the Dashboard banner uses `link "Support Icon Support Me"` and `link "Chrome Web Store Rate TubeSize"`
- Popup multi-video switcher: `[data-popup-switcher]` (`button "Previous video"`, `button "Next video"`, Arabic: `الفيديو السابق` / `الفيديو التالي`)
- Popup no-video empty state: `[data-popup-state="no-video"]` (`No video found` / Arabic: `لم يتم العثور على فيديو`)
- Popup Advanced View audio switch: `switch "Include audio in sizes"`
- Popup Changelog Notice dismiss button: `button "Dismiss"` (Arabic: `button "إغلاق"`, inside `<output>`)
- Settings language combobox: `combobox "Language"` (`#language-select`, options `English` / `العربية`)
- Settings usage alert: `switch "High data usage alert"`, `#toasterThreshold` slider (200–3000; target thumb with `--selector '[data-slot="slider-thumb"]'`)
- Settings tracking switches: `switch "Track website data usage"`, `switch "Track browser file downloads"` (optional `downloads` permission; see [usage tracking](./features/usage-tracking.md) gotchas), `switch "Sizes on YouTube thumbnails"`
- Settings advanced view: `switch "Advanced view"` (CSS fallback: `[role="switch"][aria-describedby="advancedViewToggle-description"]`)
- Dashboard chart tabs: `link "By Day"` (`a[href="#/daily"]`), `link "By Site"` (`a[href="#/sites"]`)
- Dashboard footer actions: `button "Clear All Usage Data"`, `button "Export To JSON"`, `button "Import JSON"`, dialog confirm `button "Continue"`, `button "Cancel"`
- In-page YouTube thumbnail hover preview: `#TubeSize-Hover-Host` (open shadow root; fixture cards `[data-testid="card-vod-legacy"] #thumbnail`, `[data-testid="card-live-lockup"] .yt-lockup-view-model__content-image`, `[data-testid="card-members-only"] #thumbnail`, `[data-testid="card-shorts"] #thumbnail`)
- In-page warning toaster: `#TubeSize-Toast-Host`, `button "OK"`, `button "Snooze 24h"`, `button "Disable alerts"`
- In-page quality menu badges: `.tubesize-quality-menu-panel` (YouTube under `.ytp-settings-menu`; Twitch/Kick fixtures under `#ts-fixture-quality-menu` → `menu "Quality"`)

## Evidence

Save proof artifacts under `.verify-evidence/<feature-or-task>/` (gitignored and excluded from release zips):

- Capture **both the action and the resulting state** (not only the final screen).
- Include ARIA snapshots (`snapshot <path.aria.txt>`), 2× screenshots (`screenshot <path.png>`), and `state` output showing `Badge`, IndexedDB counts/bytes, `chrome.storage.sync` / `chrome.storage.local`, `dir` (`ltr`/`rtl`), and `Errors: 0`.
- For mutations (settings toggles, language switch, clear/import, toaster suppression, changelog dismissal), always run `reload` (or revisit) followed by `state` + `snapshot` to prove persistence.
- For layout or copy changes, verify both `--lang en` (`dir=ltr`) and `--lang ar` (`dir=rtl`).
- Keep live external sites (`youtube.com`, `twitch.tv`, `kick.com` over the public internet) separate from offline `fixture:*` proofs: `fixture:*` proves TubeSize's real extension logic against recorded/synthetic platform payloads; live-internet drift against upstream site HTML/API changes cannot be proven offline without live network access and must be noted honestly.

## Cleanup

Always stop the session when done:

```bash
bun run verify stop
```

`stop` closes the Playwright `BrowserContext` (and any attached popup/CDP connection), terminates **only** the recorded server PID (never `pkill chrome`), deletes `.verify-evidence/.session.json` and the ephemeral `/tmp/ts-verify-*` profile, and **preserves all screenshots and snapshots in `.verify-evidence/`**. Sessions also auto-exit after 20 minutes of inactivity.

## Helpers

- [playwright.config.ts](../../../playwright.config.ts) — Playwright Test configuration (`chromium` and `firefox` projects, built-in `webServer` running `scripts/verify/fixtureServer.ts`, failure screenshots/traces).
- [scripts/verify/index.ts](../../../scripts/verify/index.ts) — CLI entrypoint (`bun run verify --help`), with subcommand modules under `scripts/verify/cli/`.
- [scripts/verify/browser/](../../../scripts/verify/browser/) — Chromium discovery and the isolated Playwright MV3 launcher (`launch.ts`), CDP popup attachment (`cdp.ts`), and UI readiness checks (`readiness.ts`).
- [scripts/verify/firefox/](../../../scripts/verify/firefox/) — Firefox RDP client (`rdp.ts`) and Playwright Firefox + `installTemporaryAddon` MV3 launcher (`browser.ts`).
- [scripts/verify/smoke/](../../../scripts/verify/smoke/) — Playwright Test smoke suites, one file per flow named after it (`chromium/youtubeVod.pw.ts` holds `youtube-vod`): 11 flows in `chromium/` and 5 in `firefox/`, with `test.extend` worker/test fixtures in `helpers/`. Flows share one browser session, so each sets up the settings and data it needs, and calls `resetUsage` before checking exact usage totals. The suites are invoked via `bun run verify smoke [--browser chrome|firefox] [-g <pattern>]` or `bunx playwright test`.
- [scripts/verify/fixtures.ts](../../../scripts/verify/fixtures.ts) — Local HTTP/WebSocket `/__fixture__/*` handler and Playwright `context.route(...)` platform network-boundary fixtures (served by `scripts/verify/fixtureServer.ts` for Playwright Test and `scripts/verify/server.ts` for interactive sessions).
- [scripts/verify/perf.ts](../../../scripts/verify/perf.ts) — Performance benchmarks for bundle size, uncached/cached popup size-estimation latency, cold Dashboard load latency, and extension memory/storage footprint.
- [scripts/verify/record.ts](../../../scripts/verify/record.ts) — Story runner behind `verify record`: rehearsal, then a take. `recordStage.ts` films on a frozen clock, frame by frame; `recordRender.ts` draws the cursor, click ripples, captions and per-step stills.
- [scripts/verify/seed.ts](../../../scripts/verify/seed.ts) — Deterministic 14-day (`full`) and 90-day (`heavy`) SI-unit IndexedDB seeder (compatible with Dexie `version(2)` / IndexedDB `20`, clearing `siteUsage`, `watchHistory`, `videoMetaData`, and `downloadCheckpoints`) and `inspectDb` via the MV3 service worker.
- [scripts/verify/frameMedia.ts](../../../scripts/verify/frameMedia.ts) — Frame target resolution (`--frame`), cross-frame `<iframe>` / `<video>` / `<audio>` inspection (`frames`), and playback control (`media`).
- [scripts/verify/networkRecorder.ts](../../../scripts/verify/networkRecorder.ts) — Bounded context-level HTTP response recorder (using `req.sizes()` / headers, never `resp.body()` on binary media, plus `<= 64 KB` HLS/DASH manifest capture) and TubeSize IndexedDB byte-reconciliation (`network`). Kept across `goto` navigations; cleared by `network --clear` or `seed`.
- [scripts/verify/server.ts](../../../scripts/verify/server.ts) — Detached localhost HTTP server keeping the Playwright session warm between CLI commands and attaching to toolbar popups via `chrome.action.openPopup()`.
- [scripts/verify/live/index.ts](../../../scripts/verify/live/index.ts) — Extensible real-website validation suite (`bun run verify live`, opt-in only) built on a feature-agnostic runner (`runner.ts`, `types.ts`), with one file per check in `checks/` (`customUrl.ts` handles `--url`) and shared code in `helpers/`.
