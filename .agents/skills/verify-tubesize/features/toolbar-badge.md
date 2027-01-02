# Toolbar usage badge

The toolbar usage badge displays today's cumulative all-sites internet consumption directly on the TubeSize extension icon using compact decimal SI units (for example `570K`, `12M`, `1.2G`), clears itself when today's total is `0 B`, and resets automatically on startup, install/update, and local midnight rollover.

## Sub-features

- `badge-empty-cleared` clears the extension action badge text to `""` (while setting background `rgb(102, 126, 234)`) when today's `siteUsage` total is `0` bytes.
- `badge-live-update` updates the action badge text and purple-blue background (`rgb(102, 126, 234)`) automatically after `UsageIngestion` flushes tab traffic or, once the optional `downloads` permission is granted, `DownloadTracker` commits `chrome.downloads` progress to IndexedDB.
- `badge-paused-off` shows `OFF` on an amber background (`rgba(217,119,6,255)`) while website tracking is paused, and switches back to today's total when it resumes.
- `badge-startup-rollover` refreshes the action badge and schedules the `tubesize-midnight-badge-rollover` `chrome.alarms` alarm on `chrome.runtime.onInstalled`, `chrome.runtime.onStartup`, and local midnight rollover so yesterday's total does not linger into a new day.
- `badge-clear-import-refresh` refreshes the action badge immediately after Dashboard **Clear All Usage Data** (`"" rgba(102,126,234,255)`) and **Import JSON** (formatted today total).
- `badge-si-formatting` formats compact SI labels (`<1 KB` as `B`, `<1 MB` as `K`, `<1 GB` as `M`, `>=1 GB` as `G`) using decimal base-1000 thresholds.

## How to get to it (user POV)

- Look at the TubeSize extension icon in the browser toolbar while browsing any website or downloading files.
- Inspect the icon after browser startup, local midnight rollover, generating network traffic, clearing usage data, or importing a JSON backup.

## Driving it with bun run verify

Preconditions:

- `bun run verify doctor` exits `0` with a fresh `.output/chrome-mv3` build.

- **Verify empty badge starts cleared with brand background.** Run `bun run verify start --target settings --seed empty` and `bun run verify state`. Observable result: `Badge:   "" rgba(102,126,234,255)` (set by `setupBackgroundLifecycle`'s `onInstalled` handler at profile boot) and `DB:      0 days, 0 videos, 0 B` with `Errors:  0`.
- **Verify badge updates after live site traffic and file download.** Run `bun run verify goto fixture:usage-site`, `bun run verify seed empty` (clears the bytes of the page itself), `bun run verify click --role button --name "Run all usage paths"`, `bun run verify wait --text "Done: 570000 bytes expected"`, `bun run verify wait --ms 4000`, `bun run verify state --json`, and `bun run verify state`. Observable result: `Badge:   "570K" rgba(102,126,234,255)` reflecting `570000` bytes recorded for today, with `Errors:  0`. Clicking `Download file 200 KB` leaves the badge at `"570K"`, because downloads are not counted until the optional `downloads` permission is granted.
- **Verify the paused badge.** Run `bun run verify popup open`, `bun run verify click --role button --name "Pause usage tracking"`, and `bun run verify state`, then `bun run verify click --role button --name "Resume usage tracking"` and `bun run verify state`. Observable result: `Badge:   "OFF" rgba(217,119,6,255)` while paused, then back to `"570K" rgba(102,126,234,255)` (`Errors:  0`). Run `bun run verify popup close` afterwards.
- **Verify badge refreshes on Clear and Import.** Export today's usage via `bun run verify goto daily` + `bun run verify download .verify-evidence/badge/export.json --role button --name "Export To JSON"`, clear via `bun run verify click --role button --name "Clear All Usage Data"` + `bun run verify click --role button --name "Continue"`, `bun run verify wait --text "Your data will show up here as you browse"`, and `bun run verify state` (expect `Badge:   "" rgba(102,126,234,255)` and `DB:      0 days`), then re-import via `bun run verify upload .verify-evidence/badge/export.json --role button --name "Import JSON"` and run `bun run verify state`. Observable result: Clear resets text to `""` while keeping `rgba(102,126,234,255)`, and Import restores `"570K" rgba(102,126,234,255)` (`Errors:  0`).
- **Verify compact SI formatting and midnight rollover unit rules.** Run `bun run test`. Observable result: `src/tests/lib/format.test.ts` (`999B`, `12K`, `2M`, `2.4G`) and `src/tests/background/lifecycle.test.ts` (`onStartup`, `onInstalled`, `tubesize-midnight-badge-rollover` alarm scheduling) pass.
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- `setupBackgroundLifecycle()` runs `refreshUsageBadge()` on `chrome.runtime.onInstalled` when the ephemeral profile boots (setting `"" rgba(102,126,234,255)`), before `bun run verify seed` populates IndexedDB. Because `bun run verify seed` does not call `refreshUsageBadge()`, seeded totals do not appear on the badge until live traffic, Clear, or Import triggers a refresh.
- Re-hosted classic and module `blob:` workers post `TUBESIZE_WORKER_USAGE` (`{ downloaded, uploaded }`) immediately to the page-world observer (`3000 ms` flush -> immediate `UsageBridge` `addUsage`), and `webRequest` flushes on a `3000 ms` interval in `UsageIngestion`; wait `4000 ms` after traffic completes before reading `Badge:` via `bun run verify state`.
- `chrome.action.getBadgeText({})` cannot be rendered inside a page screenshot; inspect the authoritative Chromium badge value and RGBA color via `bun run verify state` / `state --json`.
