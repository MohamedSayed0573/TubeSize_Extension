# Settings & persistence

Settings lets a user configure TubeSize's UI language (English or Arabic RTL, defaulting to `chrome.i18n.getUILanguage()` when unset), pause website usage tracking, opt in to browser download tracking, turn YouTube thumbnail sizes on or off, enable or disable the hourly video data usage alert, adjust the 200–3000 MB/hour threshold slider, and toggle Advanced View for codec/itag details in the popup, and choose a retention period for old usage. Preferences are saved in `chrome.storage.sync`, except the retention period (`chrome.storage.local`).

## Sub-features

- `settings-open-back` opens Settings from the popup header button and returns cleanly via the icon-only `Back` link (`link "Back"`, at the start of the header next to `heading "Settings" [level=1]`).
- `settings-layout` groups rows into three titled cards (`region "Data usage"`: website + download tracking, retention; `region "Videos"`: usage alert + slider, YouTube thumbnail sizes; `region "General"`: language, Advanced View), each switch named by its row title and described by its help text.
- `settings-website-tracking` toggles `switch "Track website data usage"` (`sync:trackingEnabled`). Off pauses all counting, and the badge shows `OFF`.
- `settings-download-tracking` toggles `switch "Track browser file downloads"`. It is checked only while the optional `downloads` permission is granted and is `[disabled]` (dimmed) while website tracking is off. Turning it on opens Chromium's permission prompt (can't be driven headless; see [usage tracking](./usage-tracking.md) gotchas).
- `settings-retention` picks `combobox "Delete old data"` (`#retention-select`, options `Never` / `After 90 days` / `After 180 days` / `After 365 days`; `local:usageRetentionDays`, unset by default). Turning it on or shortening it opens an `alertdialog` (`Cancel` / `Delete`), and `Delete` makes the background delete older `siteUsage`, `watchHistory` and unreferenced `videoMetaData` at once. Lengthening it or choosing `Never` saves without a dialog.
- `settings-hover-preview` toggles `switch "Sizes on YouTube thumbnails"` (`sync:hoverPreviewEnabled`, on by default); see [YouTube thumbnail hover preview](./youtube-hover-preview.md).
- `settings-advanced-view` toggles `Advanced view` and persists `advancedView` across reloads.
- `settings-toaster-alert` enables or disables `High data usage alert` and adjusts the 200–3000 MB/hour slider (`#toasterThreshold`).
- `settings-toaster-disabled-slider` disables `#toasterThreshold` (`slider "Hourly limit"` with `aria-valuetext` `<threshold> MB/hour`, value shown as `<threshold> MB/hour`) when the usage alert switch is unchecked.
- `settings-language-rtl` switches UI language (`combobox "Language"`) between `English` (`dir=ltr`) and `العربية` (`dir=rtl`), surfacing an inline `role="alert"` if saving fails.
- `settings-footer-links` renders the compact footer: `link "Github Icon GitHub"`, `link "Support Me"`, and `link "Rate TubeSize"`.

## How to get to it (user POV)

- Click the TubeSize extension icon (or press `Alt+P`) to open the popup, then click `Settings` in the popup header.
- Navigate directly to `chrome-extension://<extId>/popup.html#/settings` (or `bun run verify start --target settings` / `bun run verify goto settings`).

## Driving it with bun run verify

Preconditions:

- `bun run verify doctor` exits `0` with a fresh `.output/chrome-mv3` build.

- **Launch popup, navigate to Settings, and test Back link.** Run `bun run verify start --target popup --seed full`, capture `bun run verify screenshot .verify-evidence/settings/1-popup.png`, click `bun run verify click --role button --name "Settings"`, verify `Back` link returns to `popup.html#/` via `bun run verify click --role link --name "Back"`, then re-enter via `bun run verify click --role button --name "Settings"`. Observable result: navigates cleanly between `popup.html#/` and `popup.html#/settings` with `newErrors=0`.
- **Toggle Advanced View.** Run `bun run verify click --role switch --name "Advanced view"` and `bun run verify screenshot .verify-evidence/settings/2-toggled.png`. Observable result: `newErrors=0` and `bun run verify snapshot` shows `switch "Advanced view" [checked]`.
- **Adjust usage limit slider and verify disabled state when alert is off.** Focus the slider with `bun run verify click --selector '[data-slot="slider-thumb"]'`, run `bun run verify press ArrowRight --repeat 2`, toggle off via `bun run verify click --role switch --name "High data usage alert"`, capture `bun run verify snapshot` (confirming slider is `[disabled]`), re-enable it via `bun run verify click --role switch --name "High data usage alert"`, and run `bun run verify snapshot .verify-evidence/settings/2-settings-en.aria.txt`. Observable result: `toasterThreshold` moves from the `600` default to `700`, `#toasterThreshold` disables/re-enables with `toasterEnabled`, and the English snapshot shows `slider "Hourly limit"` with value `700` and the visible value `700 MB/hour`, `switch "Track website data usage"`, `switch "High data usage alert"`, `switch "Sizes on YouTube thumbnails"`, and `switch "Advanced view"` `[checked]` (`switch "Track browser file downloads"` unchecked), and footer links `Github Icon GitHub`, `Support Me`, and `Rate TubeSize` (`newErrors=0`).
- **Switch language to Arabic RTL.** Run `bun run verify click --role combobox --name "Language"` then `bun run verify click --role option --name "العربية"`. Observable result: page flips to `dir=rtl` with heading `الإعدادات` and Arabic section headings (`استهلاك البيانات`, `الفيديوهات`, `عام`) and row labels (`اللغة`, `العرض المتقدم`) with `newErrors=0`.
- **Confirm persistence after reload.** Run `bun run verify reload`, `bun run verify state`, `bun run verify snapshot .verify-evidence/settings/3-reloaded.aria.txt`, and `bun run verify screenshot .verify-evidence/settings/3-reloaded.png`. Observable result: `dir=rtl`, `Sync: {"advancedView":true,"language":"ar","toasterEnabled":true,"toasterThreshold":700}`, `Errors: 0`, the Arabic switches `تنبيه الاستهلاك المرتفع للبيانات` and `العرض المتقدم` remain `[checked]`, slider `الحد لكل ساعة` remains `700`, and footer links render `أيقونة جيت هب GitHub`, `ادعمني`, and `قيّم TubeSize`. (Advanced View + Arabic RTL reload persistence also runs automatically as the `settings-and-rtl` step in `bun run verify smoke`.)
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- `@base-ui/react` puts `id="advancedViewToggle"` and `id="toasterThresholdToggle"` on hidden internal checkbox inputs while interactive controls are `[role="switch"]`; always target `--role switch --name "..."` (or CSS `[role="switch"][aria-describedby="<id>-description"]`, since each row label is no longer a sibling of its switch).
- Base UI `Slider` uses an `<input type="range">` (implicit ARIA role `slider`, no `role="slider"` attribute); target `--selector '[data-slot="slider-thumb"]'` to focus the rendered thumb for keyboard adjustments. Under Arabic `dir="rtl"`, Base UI's `DirectionProvider` inverts horizontal arrow keys (`ArrowRight` decreases and `ArrowLeft` increases).
- `includeAudio` (`Include audio in sizes`) does not appear on the Settings page — it lives inside the Popup's `FormatView` and `Playlist` view whenever `Advanced view` is enabled and the estimate has separate audio (YouTube tabs, embedded YouTube iframes, and generic DASH streams with separate audio; verified in [Platform size estimation](./platform-size-estimation.md) and [Embedded and generic video detection](./embedded-generic-videos.md)).
- The GitHub footer link wraps an `<img>` with localized `alt` text, so `--name "GitHub" --exact` fails; match `"Github Icon GitHub"` (or omit `--exact`). The Support and Rate links take their names from `aria-label` (`"Support Me"`, `"Rate TubeSize"`).
- Checking the switch immediately after clicking is not enough; always run `bun run verify reload` and confirm both DOM (`snapshot`) and `chrome.storage.sync` (`state`) persisted.
