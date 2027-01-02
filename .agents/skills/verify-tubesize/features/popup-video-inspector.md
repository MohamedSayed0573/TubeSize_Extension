# Popup shell, usage cards & changelog

The Popup is the primary toolbar surface (`Alt+P` or extension icon), showing header controls to Settings and the Dashboard, a tracking pause/resume bar, clickable Today and active-site usage summary cards, a unified no-video empty state, inline error states, a one-time release changelog notice, a review prompt, and footer links (while active video quality estimation is covered in [Platform size estimation](./platform-size-estimation.md)).

## Sub-features

- `popup-header` displays the title (or active video title + duration / `Live` badge) plus `Settings` and `Dashboard` action buttons.
- `popup-tracking-bar` shows `Tracking active` with `button "Pause usage tracking"`, or `Tracking paused` with `button "Resume usage tracking"`. Clicking it flips `sync:trackingEnabled`, and the toolbar badge shows amber `OFF` while paused.
- `popup-today-usage-card` renders Today's cumulative usage button when `> 0 B` and opens `dashboard.html#/today` on click. Below the total, a down arrow shows the part that was downloaded and an up arrow the part that was uploaded (`Downloaded` and `Uploaded` in the accessible name).
- `popup-site-usage-card` renders today's cumulative usage button for the active HTTP/HTTPS tab's normalized `siteKey` (e.g. `Google Drive Usage`) and opens `dashboard.html#/site/<siteKey>` on click. It has the same downloaded and uploaded line.
- `popup-no-video` displays heading `No video found` and `Open a video or stream to see estimated data usage.` inside `[data-popup-state="no-video"]` when no estimable video is found on the active tab, beneath `TrackingStatusBar` (`Tracking active` / `Tracking paused`).
- `popup-video-switcher` displays an anchored `< 1 / N >` switcher (`[data-popup-switcher]`) above the format list when `scanTabVideos` finds two or more videos on a page (see [Embedded and generic video detection](./embedded-generic-videos.md)).
- `popup-error-states` renders inline `MediaEstimateErrorCard` (`role="alert"`, `data-error-code`, `Retry` button except `unsupported_url`) on estimation failures and `PopupError` (`[data-error-boundary="true"]`, `Retry` reload button) on route errors.
- `popup-changelog-notice` displays a one-time `New release v<version>` banner when `local:lastSeenVersion` differs from the installed extension version and hides permanently after dismissal.
- `popup-review-prompt` shows `Enjoying TubeSize?` with `Remind later` / `Don't ask again` once 7 days have passed since the popup first recorded `local:reviewFirstSeenAt` (and only if it was not dismissed or snoozed). No `verify` flag back-dates that key, so it can't be driven (see Gotchas).
- `popup-footer-links` renders the compact footer: `link "Github Icon GitHub"`, `link "Support Me"` (`Support`), and `link "Rate TubeSize"` (`Rate`, opens the browser's extension store page).

## How to get to it (user POV)

- Click the TubeSize icon in the browser toolbar or press `Alt+P` while viewing any website.
- Open `chrome-extension://<extId>/popup.html#/` directly in a tab (shows the popup shell in `no-video` mode).

## Driving it with bun run verify

Preconditions:

- `bun run verify doctor` exits `0` with a fresh `.output/chrome-mv3` build.

- **Verify changelog banner and permanent dismissal.** Run `bun run verify start --target popup --seed full --prev-version 3.0.0`, `bun run verify snapshot .verify-evidence/popup/1-changelog.aria.txt`, `bun run verify click --role button --name "Dismiss"`, `bun run verify reload`, `bun run verify snapshot .verify-evidence/popup/2-dismissed.aria.txt`, and `bun run verify state`. Observable result: initial snapshot shows `status` containing `New release v3.0.4`, `See what's changed`, and `button "Dismiss"`; after clicking dismiss and reloading, the banner is gone and `Local:` shows `"lastSeenVersion":"3.0.4"` (`Errors: 0`).
- **Verify no-video state, header Dashboard button, Today usage card, and footer links.** Run `bun run verify snapshot .verify-evidence/popup/popup.aria.txt`, `bun run verify screenshot .verify-evidence/popup/popup.png`, click `bun run verify click --role button --name "Dashboard"` (expect `dashboard.html#/daily`), return via `bun run verify goto popup`, click Today's usage card (`bun run verify click --role button --name "Total Usage Today"`), and run `bun run verify state`. Observable result: `no-video` state displays `No video found`, `Open a video or stream to see estimated data usage.`, `Tracking active`, `Settings`, `Dashboard`, `Github Icon GitHub`, `Support Me`, and `Rate TubeSize`; `Dashboard` opens `dashboard.html#/daily` and `Total Usage Today` opens `dashboard.html#/today` with `Errors: 0`.
- **Verify active-tab Google Drive site usage card and drill-down.** Start from a clean total so only the Drive fixture counts: run `bun run verify seed empty`, then `bun run verify goto fixture:google-drive`, `bun run verify click --role button --name "Trigger Drive traffic 250 KB"`, `bun run verify wait --text "Drive 250000 done"`, `bun run verify wait --ms 4500`, `bun run verify popup open`, `bun run verify snapshot .verify-evidence/popup/google-drive-popup.aria.txt`, `bun run verify screenshot .verify-evidence/popup/google-drive-popup.png`, and `bun run verify click --role button --name "Google Drive Usage"`. Observable result: real toolbar popup displays `Google Drive Usage 250.6 KB Downloaded 250.6 KB Uploaded 0 B` (250,000-byte fetch plus the 598 B fixture HTML document), `Tracking active`, and clicking it opens `dashboard.html#/site/drive.google.com` (`newErrors=0`).
- **Verify no-video state on a supported platform browse page.** Run `bun run verify goto fixture:youtube-home`, `bun run verify popup open`, `bun run verify snapshot .verify-evidence/popup/no-video.aria.txt`, and `bun run verify popup close`. Observable result: popup renders `Tracking active` above `No video found` and `Open a video or stream to see estimated data usage.` (`newErrors=0`).
- **Verify popup in Arabic RTL.** Run `bun run verify goto popup`, `bun run verify seed full --lang ar`, `bun run verify state`, `bun run verify snapshot .verify-evidence/popup/popup-ar.aria.txt`, and `bun run verify screenshot .verify-evidence/popup/popup-ar.png`. Observable result: `dir=rtl`, translated Arabic labels (`الإعدادات`, `لوحة الاستخدام`, `إجمالي الاستهلاك اليوم`, `لم يتم العثور على فيديو`), and `Errors: 0`.
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- Opening `popup.html#/` directly via `goto popup` makes the popup tab itself active and routes to `NoVideoView` — use `bun run verify popup open` on an HTTP/HTTPS or `fixture:*` tab to verify `PopupUsage` site cards or `PopupEstimateView`.
- On the very first run when `local:lastSeenVersion` is `null`, `ChangelogNotice` silently seeds `lastSeenVersion` to the running version without showing the banner; pass `--prev-version 3.0.0` to `bun run verify start` to trigger the update banner deterministically.
- When `Today`'s usage or the active site's usage is `0 B`, `PopupUsage` renders nothing rather than a `0 B` button; seed `full` or trigger site traffic first.
- The compact popup footer names its links `"Github Icon GitHub"` (icon `alt` + text), `"Support Me"`, and `"Rate TubeSize"` (both from `aria-label`). In Arabic they are `"أيقونة جيت هب GitHub"`, `"ادعمني"`, and `"قيّم TubeSize"`. The Dashboard banner uses the full footer instead (`"Support Icon Support Me"`, `"Chrome Web Store Rate TubeSize"`).
- The Today card's accessible name starts with the day of the month (for example `"23 Total Usage Today 250.6 KB Downloaded 250.6 KB Uploaded 0 B"`), so match it without `--exact`.
- The review prompt needs `local:reviewFirstSeenAt` at least 7 days old. Sessions start with a fresh profile, and setting storage directly is not a user action, so record `popup-review-prompt` as unreachable rather than faking it. `src/tests/ui/popupReviewPrompt.test.tsx` covers it.
