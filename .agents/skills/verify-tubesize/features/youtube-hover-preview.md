# YouTube thumbnail hover preview

Hovering a YouTube feed thumbnail or video title for about a second shows a small strip with estimated sizes per quality (VOD) or hourly rates (live) before the user plays the video. Members-only videos get a short note instead. Shorts and Mix cards never show the strip. Users can turn it off in Settings with `Sizes on YouTube thumbnails`.

## Sub-features

- `hover-vod-sizes` shows `1080p`/`720p`/`480p`/`360p` total sizes in `#TubeSize-Hover-Host` after an 800 ms hover on a VOD thumbnail or title. A shorter hover shows nothing and fetches nothing.
- `hover-live-rates` shows a live dot and `/hour` rates on live stream cards.
- `hover-members-note` shows `Members-only content` instead of sizes on members-only cards.
- `hover-skip-shorts-mix` never shows the strip on Shorts cards or Mix (`watch?v=…&list=…`) cards.
- `hover-dismiss-placement` removes the strip on `Escape` or when the pointer leaves. The strip sits above the thumbnail, flips below it near the top edge, and stays inside the viewport on narrow sidebar cards.
- `hover-settings-optout` stops new strips as soon as `switch "Sizes on YouTube thumbnails"` is turned off (`sync:hoverPreviewEnabled: false`), without a page reload.

## How to get to it (user POV)

- On a YouTube page with video cards (such as the home feed or a sidebar list), rest the pointer on a video thumbnail or title.
- Turn it off or on in the popup: `Settings` → `Videos` → `Sizes on YouTube thumbnails`.

## Driving it with bun run verify

Preconditions:

- `bun run verify doctor` exits `0` with a fresh `.output/chrome-mv3` build.

- **Verify VOD sizes and Escape dismissal.** Run `bun run verify start --target fixture:youtube-home --seed empty`, `bun run verify hover --selector '[data-testid="card-vod-legacy"] #thumbnail'`, `bun run verify wait --selector "#TubeSize-Hover-Host"`, `bun run verify snapshot .verify-evidence/hover-preview/vod.aria.txt --selector "#TubeSize-Hover-Host"`, `bun run verify screenshot .verify-evidence/hover-preview/vod.png`, then `bun run verify press Escape` and `bun run verify wait --selector "#TubeSize-Hover-Host" --gone`. Observable result: `status: 1080p 100.92 MB 720p 77.52 MB 480p 63.43 MB 360p 54.78 MB`, and the strip is gone after `Escape` (`newErrors=0`).
- **Verify live rates, the members-only note, and skipped Shorts.** Run `bun run verify hover --selector '[data-testid="card-live-lockup"] .yt-lockup-view-model__content-image'`, `bun run verify wait --selector "#TubeSize-Hover-Host"`, and `bun run verify snapshot --selector "#TubeSize-Hover-Host"`. Then run `bun run verify hover --selector '[data-testid="card-members-only"] #thumbnail'`, `bun run verify wait --ms 1200`, and `bun run verify snapshot --selector "#TubeSize-Hover-Host"`. Finally run `bun run verify hover --selector '[data-testid="card-shorts"] #thumbnail'`, `bun run verify wait --ms 1200 --selector "#TubeSize-Hover-Host" --gone`, and `bun run verify state`. Observable result: the live card shows `1080p 2.23 GB/hour 720p 639 MB/hour 480p 302.4 MB/hour 360p 171.36 MB/hour`, the members-only card shows `Members-only content`, the Shorts card shows no strip, and `Errors: 0`.
- **Verify the Settings opt-out.** Run `bun run verify goto settings`, `bun run verify click --role switch --name "Sizes on YouTube thumbnails"`, `bun run verify state`, `bun run verify goto fixture:youtube-home`, `bun run verify hover --selector '[data-testid="card-vod-legacy"] #thumbnail'`, and `bun run verify wait --ms 1500 --selector "#TubeSize-Hover-Host" --gone`. Observable result: `Sync:` shows `"hoverPreviewEnabled":false` and no strip appears (`Errors: 0`).
- **Run the full automated flow.** Run `bun run verify smoke -g youtube-hover-preview`. Observable result: the flow passes. It also checks the quick-hover no-fetch rule, title hover, the `ytd-video-preview` overlay keeping the strip alive, Mix cards, top-edge flip, and sidebar clamping.
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- `#TubeSize-Hover-Host` renders inside an open shadow root. `verify snapshot --selector "#TubeSize-Hover-Host"` pierces it, but `document.querySelector` on inner elements does not.
- The strip needs an 800 ms hover. Always `wait --selector "#TubeSize-Hover-Host"` (or `wait --ms 1200` before a negative check) rather than snapshotting right after `hover`.
- A later `hover` on another card replaces the strip. Asserting that a card shows nothing needs `--gone` after a wait longer than 800 ms.
- Hover estimates fill `local:youtube:<id>` media cache keys, so a later popup on that video reads from the cache.
- The fixtures only mimic YouTube's markup. `bun run verify live youtube-hover` checks the strip on real YouTube search, channel and watch-page sidebar cards. It is opt-in live-internet traffic, so ask the user first.
