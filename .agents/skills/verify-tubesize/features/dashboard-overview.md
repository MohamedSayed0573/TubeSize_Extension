# Dashboard overview

The Dashboard overview displays a user's total data usage across Today, Last 7 days, Last 30 days, and Lifetime summary cards alongside interactive `By Day` and `By Site` usage charts with hover tooltips and drill-down bar clicks, plus a clean empty state when no usage has been recorded yet.

## Sub-features

- `overview-stats-row` renders Today, Last 7 days, Last 30 days, and Lifetime byte totals as clickable summary card links (`<Title> <Bytes> View Details →`), showing daily averages (`avg <Size>/day`, averaged over the days since the first record when history is shorter than the window) on multi-day cards. Below each total, a down arrow and an up arrow show how much was downloaded and uploaded (`TrafficSplitLine`), followed by `since <date>` when the card also covers days without `uploads`.
- `overview-custom-range` opens the `Custom Range` popover from the chart header with quick presets (`This month`, `Last month`) and validated `From` / `To` date inputs that navigate to `#/<from>..<to>` (or `#/<date>` for single-day ranges).
- `overview-daily-chart` displays per-day bar chart data at `#/daily` (and redirects `#/` to `#/daily`) alongside the shared pluralized day-count pill (shown on both `#/daily` and `#/sites`).
- `overview-sites-chart` switches to per-site horizontal bar chart at `#/sites` via `link "By Site"`, omitting sites under `1 MB` and showing up to the top `10` sites.
- `overview-chart-tooltips` renders site breakdown tooltips on hover over `By Day` bars and per-site totals on hover over `By Site` bars.
- `overview-bar-navigation` navigates to `#/<YYYY-MM-DD>` when clicking a day bar in `By Day`, and to `#/site/<siteName>` when clicking a site bar in `By Site`.
- `overview-empty-state` renders `Your data will show up here as you browse` cleanly without errors when IndexedDB has zero rows (keeping `StatsRow` visible at `0 B` while hiding the chart header, tabs, and day-count pill).
- `overview-rtl` renders Arabic copy and `dir="rtl"` layout cleanly across both `#/daily` and `#/sites` without broken charts or overflow.

## How to get to it (user POV)

- Click `Dashboard` in the TubeSize popup header, or click `Back to Dashboard` from any drill-down or 404 page.
- Open `chrome-extension://<extId>/dashboard.html` (automatically redirects `#/` to `#/daily`).
- Switch between `By Day` and `By Site` in the chart header, hover bars for tooltips, or click a bar to drill down.

## Driving it with bun run verify

Preconditions:

- `bun run verify doctor` exits `0` with a fresh `.output/chrome-mv3` build.

- **Open seeded Daily overview via `#/` redirect and verify chart tooltip + bar drill-down.** Run `bun run verify start --target "#/" --seed full`, `bun run verify state`, `bun run verify snapshot .verify-evidence/overview/daily.aria.txt`, `bun run verify wait --selector '.recharts-bar-rectangle path'`, `bun run verify hover --selector '.recharts-bar-rectangle path' --nth 0`, `bun run verify screenshot .verify-evidence/overview/daily.png`, then `bun run verify click --selector '.recharts-bar-rectangle path' --nth 0`. Observable result: `#/` redirects to `dashboard.html#/daily`, `DB: 14 days, 6 videos`, `dir=ltr`, `daily.png` shows 14 daily bars + `StatsRow` + tooltip (`All`, top 3 sites, `+<N> more`), and clicking the bar navigates to `dashboard.html#/YYYY-MM-DD` (`newErrors=0`).
- **Switch to By Site chart and verify tooltip + site drill-down.** Return via `bun run verify goto daily`, click `bun run verify click --role link --name "By Site"`, `bun run verify wait --selector '.recharts-bar-rectangle path'`, `bun run verify hover --selector '.recharts-bar-rectangle path' --nth 0`, `bun run verify screenshot .verify-evidence/overview/sites.png`, and `bun run verify click --selector '.recharts-bar-rectangle path' --nth 0`. Observable result: `dashboard.html#/sites` renders horizontal site bars sorted descending (`youtube.com` first) with hover tooltip in `sites.png`, and clicking the top bar opens `dashboard.html#/site/youtube.com` (`newErrors=0`).
- **Verify empty state.** Run `bun run verify goto daily`, `bun run verify seed empty`, `bun run verify state`, `bun run verify snapshot .verify-evidence/overview/empty.aria.txt`, and `bun run verify screenshot .verify-evidence/overview/empty.png`. Observable result: `DB: 0 days`, `Errors: 0`, `StatsRow` displays `0 B` cards, the chart tabs/day-count pill hide, and `Your data will show up here as you browse` renders without triggering `DashboardErrorPage`.
- **Verify Arabic RTL layout and pluralization across Daily and Sites charts.** Run `bun run verify seed full --lang ar`, `bun run verify state`, `bun run verify snapshot .verify-evidence/overview/daily-ar.aria.txt`, `bun run verify screenshot .verify-evidence/overview/daily-ar.png`, then switch to By Site via `bun run verify click --role link --name "حسب الموقع"`, `bun run verify wait --selector '.recharts-bar-rectangle path'`, and `bun run verify screenshot .verify-evidence/overview/sites-ar.png`. Observable result: `dir=rtl`, `Errors: 0`, heading `الاستهلاك اليومي` / `الاستهلاك حسب الموقع`, summary links (`اليوم`, `آخر 7 أيام`), and day-count pill (`14 يومًا`) render cleanly while both Recharts charts stay `dir="ltr"` without overlapping labels.
- **Teardown.** Run `bun run verify stop`.

## Gotchas

- Dexie maps schema `version(2)` (`siteUsage`, `watchHistory`, `videoMetaData`, `downloadCheckpoints`) to IndexedDB version `20` (`N * 10`). Always use `bun run verify seed` rather than opening `indexedDB.open("TubeSize", 1)` manually.
- `dashboard.html` lives on `chrome-extension://<extId>`; IndexedDB data seeded on a normal web tab is invisible to the dashboard.
- `ChartSites` drops any site below `1,000,000` bytes (`1 MB`) and caps display at `10` sites; small traffic recorded on `fixture:usage-site` (`570 KB`) appears in `By Day`, `StatsRow`, and `AllSitesTable`, not in `By Site` until `>= 1 MB` (when `usage.length > 0` but every site is `< 1 MB`, `ChartSites` renders an empty chart frame with no bars and no `NoUsageData` fallback, so `wait --selector '.recharts-bar-rectangle path'` will time out).
- Visually inspect `daily.png`, `sites.png`, and `sites-ar.png` to confirm chart bars rendered (not just empty axes).
