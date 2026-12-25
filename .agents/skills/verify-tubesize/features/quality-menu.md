# Quality menu injection

Quality menu injection embeds estimated file size or hourly rate badges directly alongside resolution labels inside the native player quality menu on YouTube (`.ytp-settings-menu .ytp-quality-menu`), Twitch (`[data-a-target="player-settings-submenu-quality-option"]` radios), and Kick (Radix `[data-radix-menu-content] [role="menuitemradio"]` rows), updating in place and cleaning up automatically across SPA navigations. Each platform is a `QualityMenuAdapter` in `src/entrypoints/content/qualityMenuInjector.ts`.

## Sub-features

- `qmenu-vod-badges` injects primary VOD download sizes (for example `2160p` → `862.67 MB`, `1080p` → `100.92 MB`, `720p` → `77.52 MB`) into `.ytp-quality-menu` menu items.
- `qmenu-live-rates` injects hourly bandwidth rates (for example `2160p` → `8.17 GB/hour`, `1080p` → `2.23 GB/hour`, `720p` → `639 MB/hour`) when watching a YouTube Live stream.
- `qmenu-skip-non-standard` leaves non-numeric entries (`Auto`) and `.ytp-premium-label` items (`1080p Premium`) untouched with zero duplicate badges.
- `qmenu-dynamic-open` reacts via `MutationObserver` when `.ytp-quality-menu` is opened after initial video load without causing mutation loops.
- `qmenu-twitch-kick-live-rates` injects `/hour` badges inline after each Twitch/Kick tier label (`1080p60(Source)` → `1.8 GB/hour`, `720p60` → `1.08 GB/hour`, `480p` → `180 MB/hour`), leaves `Auto` and tiers without a Display Format (`160p` in the fixtures) untouched, and still badges Kick's `Login required` `1080p60` row.
- `qmenu-spa-cleanup` handles `wxt:locationchange` SPA transitions cleanly, removing old `.tubesize-quality-menu-panel` badges on navigation to non-video pages and updating badges on navigation to a new video.

## How to get to it (user POV)

- Open any YouTube video, Shorts, or live stream page (`/watch`, `/shorts`, `/live` on `youtube.com` / `www.youtube.com`), click the player gear icon (`Settings`), and open the `Quality` submenu.
- Navigate via YouTube's client-side links between videos or back to the YouTube Home feed.
- On a Twitch or Kick live channel or VOD, click the player gear (`Settings`) and open `Quality`.

## Driving it with bun run verify

Preconditions:

- `bun run verify doctor` exits `0` with a fresh `.output/chrome-mv3` build.

- **Verify VOD quality menu badges and skipped rows.** Run `bun run verify start --target fixture:youtube-vod --seed empty`, `bun run verify click --role button --name "Open Quality Menu"`, `bun run verify wait --selector ".tubesize-quality-menu-panel"`, `bun run verify snapshot .verify-evidence/youtube-quality-menu/vod.aria.txt --selector ".ytp-settings-menu"`, `bun run verify screenshot .verify-evidence/youtube-quality-menu/vod.png`, and `bun run verify state`. Observable result: `2160p` displays `862.67 MB`, `1080p` displays `100.92 MB`, `720p` displays `77.52 MB`, while `1080p Premium` and `Auto` have no injected size badge (`Errors: 0`).
- **Verify live-stream hourly badges across SPA navigation.** Run `bun run verify click --role button --name "Close Quality Menu"`, `bun run verify click --role button --name "SPA navigate to Live"`, `bun run verify wait --ms 600`, `bun run verify click --role button --name "Open Quality Menu"`, `bun run verify wait --selector ".tubesize-quality-menu-panel"`, `bun run verify snapshot .verify-evidence/youtube-quality-menu/live.aria.txt --selector ".ytp-settings-menu"`, `bun run verify screenshot .verify-evidence/youtube-quality-menu/live.png`, and `bun run verify state`. Observable result: quality items show live `/hour` rates (`2160p` `8.17 GB/hour`, `1440p` `4.12 GB/hour`, `1080p` `2.23 GB/hour`, `720p` `639 MB/hour`) instead of the previous VOD's sizes (`Errors: 0`).
- **Verify SPA navigation cleanup to non-video page.** Run `bun run verify click --role button --name "SPA navigate to Home"`, `bun run verify wait --selector ".tubesize-quality-menu-panel" --gone`, and `bun run verify state`. Observable result: all `.tubesize-quality-menu-panel` elements are removed and no runtime errors occur (`Errors: 0`).
- **Verify Twitch and Kick live hourly badges.** For each of `fixture:twitch-live` and `fixture:kick-live`: run `bun run verify start --target <fixture> --seed empty`, `bun run verify click --role button --name "Open Quality Menu"`, `bun run verify wait --selector ".tubesize-quality-menu-panel"`, `bun run verify snapshot .verify-evidence/quality-menu/<platform>.aria.txt --selector "#ts-fixture-quality-menu"`, and `bun run verify state`. Observable result: `menu "Quality"` shows `1080p60(Source)1.8 GB/hour` (Kick: `1080p601.8 GB/hour Login required`), `720p601.08 GB/hour`, `480p180 MB/hour`, while `Auto` and `160p` have no badge (`Errors: 0`). `bun run verify smoke -g twitch-and-kick-live` asserts the same.
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- Twitch portals its settings menu into a body-level `.tw-dialog-layer` and Kick portals its Radix dropdown outside the player, so both adapters observe `body`. The `fixture:twitch-*` / `fixture:kick-*` menus mirror markup captured from the live sites on 2026-12-18; if live Twitch/Kick change their markup, update the adapter selectors and those fixtures together.
- Twitch/Kick formats are deduplicated by height, so `720p60` and `720p30` rows (when a channel offers both) show the same estimate.

- `injectQualityMenu()` waits up to `5000 ms` (`SETTINGS_WAIT_TIMEOUT`) for `.ytp-settings-menu` to exist in the DOM; the container must be present shortly after navigation finishes.
- Quality menu injection runs independently of `sync:toasterEnabled` (disabling the usage warning toaster in Settings does not disable quality menu badges) and only runs on `/watch`, `/shorts`, and `/live` on `www.youtube.com` / `youtube.com` (not `/embed/<id>` iframes).
- Because `fixture:youtube-vod` keeps its `1080p` canvas `<video>` across `SPA navigate to Live`, the `1080p` live rate (`2.23 GB/hour`, above the default `toasterThreshold`) mounts `#TubeSize-Toast-Host` in the corner during the live step; this does not affect `--selector ".ytp-settings-menu"` snapshots, though the toast is visible in `live.png`.
- `qualityMenuInjector` matches `.ytp-menuitem-label` elements inside `.ytp-panel.ytp-quality-menu .ytp-panel-menu` by `parseInt(span.textContent)` and reads primary size from the `DisplayFormat[]` projected by `projectEstimateFormats(estimate)` (always including audio — `formatDisplaySizes(format).primary`).
- On live `youtube.com`, YouTube frequently changes player DOM classes or injects A/B premium labels; `fixture:youtube-*` proves TubeSize's injector against the expected `.ytp-settings-menu` → `.ytp-panel.ytp-quality-menu` → `.ytp-panel-menu` → `.ytp-menuitem-label` → `div > span` structure (and `scripts/verify/browser/launch.ts` passes `--disable-gpu`, deterministically selecting VP9 itag `313` / `862.67 MB` at `2160p`).
