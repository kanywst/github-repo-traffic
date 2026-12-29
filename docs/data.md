# Data

[README](../README.md)

## How the data works

- Each run records the days the API returned, which are the last 14 days, with or without today. A missed run does no harm if the next one comes within 14 days. A longer outage leaves a gap, which the dashboard draws hatched and not as zero.
- Incomplete days are dashed: today, a partial first or last week, and any day on which only some of the selected repos were collected. Deltas compare only days that were collected in both periods, and leave out today.
- Unique visitors cannot be summed. GitHub's daily `uniques` counts each day on its own, so their sum is shown as *visitor-days*. The deduplicated number exists only for GitHub's 14-day window, and is shown as *Unique visitors*.
- Referrers and paths are rolling 14-day windows, kept as one snapshot per run and never added together. The dashboard shows the latest window, when each entry first appeared, and its best window.
- Stars are a daily snapshot of the star count, starting the day collection began.
- A repo that is excluded, dropped from `OWNERS`, archived or no longer pushable stops being published. A renamed or transferred repo keeps its history under the new name. A repo that is deleted or made private has its file removed from the `data` branch, but earlier commits on that branch still contain it.

Files on the `data` branch:

```text
<owner>/<repo>.json   views, clones, coverage, stars, referrer/path snapshots, 14-day rollups, releases
_pages.json           optional: daily GitHub Pages visits per repo, from GoatCounter
_status.json          last run: token owner (for the header avatar), selected repos, per-repo errors
```

A per-repo error with status 403 usually means the token lacks access: missing scope, SSO not authorized, or a fine-grained token awaiting approval. Rate limits are retried and reported as 429.

## Pages visits

GitHub has no traffic numbers for `*.github.io` sites, only for the repo page on github.com. If the sites report to [GoatCounter](https://www.goatcounter.com), the dashboard can show their visits too. Put this in the `<head>` of every site, with your own site code. The host goes into the path, so one account can hold every site:

```html
<script>window.goatcounter = { path: (p) => location.host + p };</script>
<script data-goatcounter="https://MYCODE.goatcounter.com/count" async src="https://gc.zgo.at/count.v5.js" integrity="sha384-atnOLvQb9t+jTSipvd75X2yginT4PjVbqDdlJAmxMm+wYElFmeR6EmLP5bYeoRVQ" crossorigin="anonymous"></script>
```

Then set `GOATCOUNTER_CODE` and `GOATCOUNTER_TOKEN`. Counting starts when the tag goes live; nothing earlier can be recovered.

- Only a daily total per collected repo is stored, in `_pages.json` on the `data` branch. Single paths are not, because anyone can send any path to GoatCounter's public endpoint.
- Visits to a path that matches no collected repo count for `<owner>.github.io`.
- A visit is one visitor on one page, so someone who reads three pages counts three times. Days are UTC, like GitHub's.

## Icon

The header and favicon show the token owner's GitHub avatar, which is bundled at build time. Visitors' browsers never fetch it from GitHub. Without collected data, the site falls back to `site/icon.svg`.
