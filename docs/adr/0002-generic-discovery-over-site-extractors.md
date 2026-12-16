---
status: accepted
---

# Keep non-platform video estimation strictly generic (no site-specific extractors)

Beyond TubeSize's first-class **Platforms** (`youtube`, `twitch`, `kick`), **Page Video Discovery** and **Generic Media Estimation** rely exclusively on generic web standards — DOM scanning (`<video>`, `<iframe>`, EME `mediaKeys`), HTTP headers (`Content-Type`, `Content-Range`, `Content-Length`), standard `.m3u8`/`.mpd` manifests, byte-range query normalization, and standard ISO BMFF (MP4) init-header boxes — and do not add site-specific media extractors, DOM/GraphQL scrapers, or CDN-specific URL parsers (such as Meta `efg` or inline `dash_manifest` scraping). Site-specific extractors break silently whenever a site changes its markup or internal API and create unbounded ongoing maintenance across every site added.

## Considered Options

- **Per-site media extractors (e.g. scraping inline DASH XML or GraphQL JSON on Facebook, Instagram, Vimeo, X):** rejected because maintaining fragile site-specific parsers for every video host does not scale for a small extension, and would encourage coupling generic discovery to individual sites instead of strengthening standards-based detection.

## Consequences

- Sites that embed manifests inline in page JSON and only stream the currently selected quality over HTTP (such as Facebook and Instagram) display an estimate for the **currently playing** resolution rather than a full pre-switch quality ladder.
- Adding full multi-resolution ladders or metadata for another service requires deliberately promoting it to a first-class **Platform** (with its own explicit maintenance commitment), not slipping site-specific parsing into **Page Video Discovery** or **Generic Media Estimation**.
