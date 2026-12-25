# github-repo-traffic

A dashboard for GitHub traffic across your repos and your orgs' repos in one place, with history kept past GitHub's 14-day limit.

GitHub only keeps the last 14 days of views and clones. A scheduled workflow fetches them every day, keeps the history on a `data` branch, and deploys a static dashboard to GitHub Pages.

- Views, visitor-days, clones and stars over time, daily or weekly
- Comparison with the previous period, as deltas and as an overlay
- Every repo shown: the top repos in color, the rest as individual lines, plus a small chart per repo and a sortable table
- Referrers and popular content, with when each referrer first appeared and its best 14-day window
- Spike detection, release markers, dashed incomplete days, and hatched spans for days that were never collected
- Filters for owner, repo and date range, kept in the URL so a view can be shared
- Keyboard shortcuts (press `?`, can be turned off), CSV export, dark mode
- [shields.io endpoint](https://shields.io/badges/endpoint-badge) badges for public repos

No dependencies. The collector and the build are plain Node scripts, and the site is HTML, CSS and JS with hand-drawn SVG.

## Set up your own

1. Click **Use this template** to make your own copy, and leave **Include all branches** unchecked. That option would copy this repo's `data` branch, and someone else's repos would show up on your dashboard. A fork has the same problem and also starts with scheduled workflows disabled.
2. Create a token. It needs push access to the repos, because GitHub only shows traffic to people who can push.
   - **Classic PAT** (works across your account and several orgs): give it `public_repo` and `read:org`. Use `repo` instead of `public_repo` only if you set `INCLUDE_PRIVATE`. If an org uses SSO or restricts classic tokens, authorize the token for that org. Set an expiration you will remember. When the token expires, collection stops, and a gap of more than 14 days cannot be filled later.
   - **Fine-grained PAT**: it covers only one owner, so use it only if you track a single user or org. Set *Repository access* to **All repositories**, and grant *Administration: read* and *Metadata: read*. Release markers on private repos also need *Contents: read*. If the org requires approval, the token reads nothing private until it is approved.
3. In the repo's **Settings → Secrets and variables → Actions**, set the following:

   | Name | Kind | Value |
   | --- | --- | --- |
   | `TRAFFIC_TOKEN` | secret | the token |
   | `OWNERS` | variable | comma-separated users and orgs, e.g. `octocat,my-org`. Empty means only the token owner's own repos. `*` means every owner you can push to. |
   | `EXCLUDE` | variable | optional. Comma-separated `owner/repo` entries to skip. |
   | `INCLUDE_PRIVATE` | variable | `true` to collect and publish private repos. Default is off. It is refused when this repo is public. |
   | `INCLUDE_FORKS` | variable | `true` to include forks. |
   | `GOATCOUNTER_CODE` | variable | optional. Your [GoatCounter](https://www.goatcounter.com) site code, to count page views of the dashboard itself. Off when empty. |
   | `GOATCOUNTER_TOKEN` | secret | optional. A GoatCounter API token with *Read statistics*, to show visits to your GitHub Pages sites. See [Pages visits](#pages-visits). |

4. In **Settings → Pages**, set **Source** to **GitHub Actions**.
5. In **Actions → Collect traffic**, click **Run workflow**. After that it runs every day at 07:10 and 13:10 UTC, because GitHub publishes a day's traffic some hours after that day ends. GitHub can delay scheduled runs, and in a public repo it disables them after 60 days without activity. Each scheduled run calls the workflow's enable endpoint to keep the schedule alive; GitHub does not document that this resets the clock, so if the workflow ever shows as disabled, re-enable it in the Actions tab.

Collected repos are those you own or belong to through an org (`owner,organization_member`) and can push to. Archived repos are skipped, and so are forks and private repos unless you turn them on.

> [!WARNING]
> The dashboard, and the `data` branch of a public repo, are public. That includes traffic figures that GitHub otherwise shows only to people with push access. This matters most for org repos, so set `OWNERS` deliberately.
>
> A Pages site can be made private only by an organization on GitHub Enterprise Cloud. Everywhere else, Pages stays public even when the repo is private. Turn on `INCLUDE_PRIVATE` only in that setup.

## How the data works

- **Coverage.** Each daily run records the days the API actually returned, which are the last 14 days, with or without today. A missed run does no harm as long as the next one comes within 14 days. A longer outage leaves a gap, and the dashboard draws it hatched instead of as zero.
- **Incomplete days are dashed.** This covers today (still being counted), a partial first or last week, and any day only some of the selected repos were collected. Deltas compare only days that were collected in both periods, and they leave out the day still being counted.
- **Uniques can't be summed.** GitHub's daily `uniques` counts each day on its own. Their sum is shown as *visitor-days*. The real deduplicated number exists only for GitHub's 14-day window, and is shown as *Unique visitors*.
- **Referrers and paths** are rolling 14-day windows, kept as one snapshot per run. They are never added together across runs. The dashboard shows the latest window, when each entry first appeared, and its best window.
- **Stars** are a daily snapshot of the star count, starting the day collection began.
- **Repos that leave the selection** stop being published. This covers repos excluded, dropped from `OWNERS`, archived, or no longer pushable. A renamed or transferred repo keeps its history under the new name. A repo that is deleted or made private has its file removed from the `data` branch. Earlier commits on that branch still contain it.

Files on the `data` branch:

```text
<owner>/<repo>.json   views, clones, coverage, stars, referrer/path snapshots, 14-day rollups, releases
_pages.json           optional: daily GitHub Pages visits per repo, from GoatCounter
_status.json          last run: token owner (for the header avatar), selected repos, per-repo errors
```

A per-repo error with status 403 usually means the token lacks access: missing scope, SSO not authorized, or a fine-grained token awaiting approval. Rate limits are retried and reported as 429.

## Pages visits

GitHub has no traffic numbers for `*.github.io` sites: everything above is about the repo page on github.com. If the sites report to [GoatCounter](https://www.goatcounter.com), the dashboard can show their visits too. Put this in the `<head>` of every site, with your own site code. The host goes into the path, so one account can hold every site:

```html
<script>window.goatcounter = { path: (p) => location.host + p };</script>
<script data-goatcounter="https://MYCODE.goatcounter.com/count" async src="https://gc.zgo.at/count.v5.js" integrity="sha384-atnOLvQb9t+jTSipvd75X2yginT4PjVbqDdlJAmxMm+wYElFmeR6EmLP5bYeoRVQ" crossorigin="anonymous"></script>
```

Then set `GOATCOUNTER_CODE` and `GOATCOUNTER_TOKEN`. Counting starts when the tag goes live; nothing earlier can be recovered.

- Only a daily total per collected repo is stored, in `_pages.json` on the `data` branch. Single paths are not, because anyone can send any path to GoatCounter's public endpoint.
- Visits to a path that matches no collected repo count for `<owner>.github.io`.
- A visit is one visitor on one page, so someone who reads three pages counts three times. Days are UTC, like GitHub's.

## Badges

For a public repo:

```text
https://img.shields.io/endpoint?url=https://<user>.github.io/<this-repo>/badges/<owner>/<repo>/views.json
```

`clones.json` works the same way.

## Local

```sh
npm run preview                                 # synthetic sample data at http://127.0.0.1:8765 (needs python3)
GITHUB_TOKEN=... OWNERS=me npm run collect      # writes ./data
npm run build                                   # ./data -> ./dist
```

Requires Node 22 or newer. The workflow uses Node 24.

## Icon

The header and favicon show the token owner's GitHub avatar, which is bundled at build time. Visitors' browsers never fetch it from GitHub. Without collected data, the site falls back to `site/icon.svg`.

## License

[MIT](LICENSE)
