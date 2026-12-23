---
status: accepted
---

# PNG Export shows only daily totals; CSV dropped; JSON Export retires with account sync

The **PNG Export** (TUB-68) is a 16:9 image of the daily totals across all sites for the last 30 days, including today (the existing `"month"` **Usage Range**, so its total and daily average equal the dashboard Month card). It shows the total, the daily average and the busiest day above a single-colour bar chart, where every bar is dated on the axis and only the busiest day shows its amount. It shows no site, platform, channel or video information. It is rendered from a React component and rasterized locally with an established DOM-to-image library, follows the dashboard's light/dark theme and UI language (including Arabic RTL), and is reached from a dashboard dialog with a live preview, **Download PNG** and **Copy image**. The export button is disabled when the period has no usage. Files are named `tubesize-last-30-days-<YYYY-MM-DD>.png`.

## Considered Options

- **Monthly "data receipt" with top sites, per-site hide checkboxes and an "Other" row** (original TUB-68): rejected. Daily totals alone are enough to share and reveal nothing about which sites were visited, so no per-site hiding UI is needed.
- **Calendar-month picker**: rejected in favour of the rolling 30 days, which reuses the existing range query and needs no picker.
- **Hand-drawn Canvas 2D**: rejected. Getting Arabic RTL and mixed-direction text right by hand is error-prone, and AGENTS.md prefers established packages.
- **CSV export** (TUB-70): dropped (canceled). It has no planned use.
- **Upgrading the JSON Export to a full, mergeable backup** (TUB-24): canceled. Account sync (TUB-31) will replace the JSON Export, so upgrading its format isn't worth it.

## Consequences

- The **JSON Export** stays as it is until TUB-31 ships, and then it is removed. This is a deliberate trade-off: from then on, users who do not sign in will have no file-based backup or migration path.
