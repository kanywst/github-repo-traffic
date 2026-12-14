# github-repo-traffic

A dashboard for GitHub traffic across every repo you can push to: your own and those of your orgs, all in one place, with history kept past GitHub's 14-day limit.

GitHub only keeps the last 14 days of views and clones. A scheduled workflow fetches them every day, keeps the history on a `data` branch, and deploys a static dashboard to GitHub Pages.

- Views, visitor-days, clones and stars over time, daily or weekly
- Comparison with the previous period, as deltas and as an overlay
- A line for each repo's views, plus a sortable table with sparklines
- Referrers and popular content, with when each referrer first appeared and its best 14-day window
- Spike detection, release markers, and hatched spans for days that were never collected
- Filters for owner, repo and date range, kept in the URL so a view can be shared
- Keyboard shortcuts (press `?`), CSV export, dark mode
- [shields.io endpoint](https://shields.io/badges/endpoint-badge) badges for public repos

No dependencies. The collector and the build are plain Node scripts, and the site is HTML, CSS and JS with hand-drawn SVG.

## Set up your own

1. Click **Use this template** to make your own copy. A copy made with **Use this template** starts with an empty history and has scheduled workflows enabled. A fork disables them until you turn them on in the Actions tab.
2. Create a token. It needs push access to the repos, because GitHub only shows traffic to people who can push.
   - **Classic PAT**: give it `public_repo` for public repos only, or `repo` to include private repos. Add `read:org` as well. If an org uses SSO or restricts classic tokens, authorize the token for that org too.
   - **Fine-grained PAT**: it covers only one owner, so use it only if you track a single user or org. Grant it *Administration: read* and *Metadata: read*.
3. In the repo's **Settings → Secrets and variables → Actions**, set the following:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `TRAFFIC_TOKEN` | secret | the token |
   | `OWNERS` | variable | comma-separated users and orgs, e.g. `octocat,my-org`. Empty means every owner you can push to. |
   | `EXCLUDE` | variable | optional. `owner/repo` entries to skip. |
   | `INCLUDE_PRIVATE` | variable | `true` to collect and publish private repos. Default is off. |
   | `INCLUDE_FORKS` | variable | `true` to include forks. |

4. In **Settings → Pages**, set **Source** to **GitHub Actions**.
5. In **Actions → Collect traffic**, click **Run workflow**. It then runs every day at 23:40 UTC.

> [!WARNING]
> The Pages site of a public repo is public, and so is the `data` branch. With `INCLUDE_PRIVATE=true`, the names, paths and traffic of your private repos are published as well. Turn it on only when the repo is private, and Pages is restricted to your account or org where your plan allows that.

## How the data works

- **Coverage.** Each daily run fetches the 14 days ending that day. A missed run is no problem as long as the next one comes within 14 days. A longer outage leaves a gap, and the dashboard draws it hatched instead of as zero.
- **Today is partial.** Traffic is bucketed by UTC day, and the last day is still filling up, so it is drawn dashed. Later runs overwrite it with the higher count.
- **Uniques can't be summed.** GitHub's daily `uniques` counts each day on its own. Their sum is shown as *visitor-days*. The real deduplicated number exists only for GitHub's 14-day window, and is shown as *Unique visitors*.
- **Referrers and paths** are rolling 14-day windows, kept as one snapshot per run. They are never added together across runs. The dashboard shows the latest window, when each entry first appeared, and its best window.
- **Stars** are a daily snapshot of the star count, starting the day collection began.

Files on the `data` branch:

```text
<owner>/<repo>.json   views, clones, stars, referrer/path snapshots, 14-day rollups, releases
_status.json          last run: repo count and per-repo errors (403 = no push access)
```

## Local

```sh
npm run preview                       # synthetic sample data, http://127.0.0.1:8765
GITHUB_TOKEN=... OWNERS=me npm run collect   # writes ./data
npm run build                         # ./data -> ./dist
```

Requires Node 20 or newer.

## Icon

Replace `site/icon.svg` with your own image. It is used both as the header mark and as the favicon.
