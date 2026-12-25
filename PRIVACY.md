# Privacy Policy for TubeSize

**Effective date:** 2026-12-25

TubeSize tracks data usage across all websites and estimates YouTube, Twitch, and Kick video sizes. Your usage data stays in your browser. Nothing is sent to the developer.

## What is stored

- **Per-site totals:** date + origin (for example `https://example.com`) + bytes. No full URLs, paths, titles, or content.
- **Per-video totals:** date + `platform:videoId` (YouTube ID, Twitch VOD ID or channel, Kick VOD ID or channel) + bytes.
- **Video display data:** title, channel name/URL, thumbnail, platform. Twitch/Kick entries also keep the visited page URL; YouTube entries do not.
- **Size-estimate cache:** video IDs, durations, quality/bitrate estimates. Stops being used after 3 days and is deleted on next read; entries never read again remain until storage is cleared.
- **Settings:** alert on/off, alert threshold, cache duration, language, retention period.

## Where it is stored

- Usage, per-video totals, and video display data: IndexedDB on your device. Kept until you delete it, unless you choose a retention period (see Deletion).
- Size-estimate cache: `chrome.storage.local` on your device.
- Settings: `chrome.storage.sync` (may sync via your browser profile), except the retention period, which stays in `chrome.storage.local` on your device.

## What is transmitted

Nothing goes to the developer, advertisers, or analytics services. To estimate sizes, the extension fetches public metadata directly from YouTube, Twitch (including GraphQL, usher, playlist/CDN), Kick (including playback/IVS/CDN), and HLS playlists, including small byte-range samples. If you are logged in to those sites, your browser may send their cookies with those requests per their own policies. To display the current site's icon, the popup requests the open site's `/favicon.ico` directly from the site (typically served from the browser cache since the site is already open), which can observe your IP address and the request timing. On Chromium the browser's local icon cache is used instead when available. The dashboard never requests website icons on Firefox (it shows a placeholder icon); on Chromium it uses the local icon cache.

## Sharing

TubeSize does not sell data and does not share it except as needed for its features, for legal/security reasons, or in a merger or asset sale. TubeSize's use of data complies with the Chrome Web Store Limited Use requirements: no personalized advertising, no sale, no human reads except for security, legal, user-requested support, or abuse prevention.

## Deletion

- **Dashboard > Clear All Usage Data** deletes usage, per-video totals, and video display data.
- **Settings > Delete old data** (off by default) deletes usage, per-video totals, and the display data of videos no longer in your history once they are older than the 90, 180, or 365 days you choose.
- **Dashboard > Import JSON** replaces per-site totals only; **Export To JSON** saves per-site totals only (no per-video totals or video display data).
- Cache entries stop being used after 3 days and are removed on next read. Removing the extension or clearing browser extension storage deletes remaining local data. Synced settings follow your browser sync controls.

## Security

HTTPS for platform requests; data kept in IndexedDB and extension storage on your device. No storage method is fully secure, but handling is limited to what the features need.

## Permissions

`activeTab` (current supported tab when you open the popup), `alarms` (local midnight rollover to refresh the toolbar usage badge and delete usage past your retention period), `scripting` (inspect `<video>` elements on the active tab when the popup opens on non-platform sites), `storage` (cache + settings), `webRequest` (read `Content-Length` on `<all_urls>` to count bytes), `favicon` on Chromium only (site icons via the browser's local `/_favicon/` cache; on Firefox the popup requests the open site's `<origin>/favicon.ico` directly, and the dashboard shows a placeholder without any website requests), `<all_urls>` host/content scripts (count all-sites usage; size overlays only on YouTube/Twitch/Kick), and optional `downloads` (opt-in via **Settings > Browser Download Tracking** to count browser-managed file downloads toward daily per-site usage).

## Changes and contact

Updates get a new effective date. Contact: Mohamed Sayed, mohamedsaid0573@gmail.com. Listing: https://chromewebstore.google.com/detail/tubesize/bdpkcpbkonollfbgcnkknkjdbfpacnoi
