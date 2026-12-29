# github-repo-traffic

github-repo-traffic is a dashboard for the views, clones and stars of your repos and your orgs' repos.

GitHub keeps only the last 14 days of traffic. A scheduled workflow fetches it every day, keeps the history on a `data` branch, and deploys a static site to GitHub Pages.

It also shows referrers, popular content, releases, a comparison with the previous period, and badges for public repos. The collector and the build are Node scripts without dependencies.

The author's own dashboard is at <https://kanywst.github.io/github-repo-traffic/>.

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
   | `GOATCOUNTER_TOKEN` | secret | optional. A GoatCounter API token with *Read statistics*, to show visits to your GitHub Pages sites. See [Pages visits](docs/data.md#pages-visits). |

4. In **Settings → Pages**, set **Source** to **GitHub Actions**.
5. In **Actions → Collect traffic**, click **Run workflow**. After that it runs every day at 07:10 and 13:10 UTC, because GitHub publishes a day's traffic some hours after that day ends. GitHub can delay scheduled runs, and in a public repo it disables them after 60 days without activity. Each scheduled run calls the workflow's enable endpoint to keep the schedule alive; GitHub does not document that this resets the clock, so if the workflow ever shows as disabled, re-enable it in the Actions tab.

Collected repos are those you own or belong to through an org (`owner,organization_member`) and can push to. Archived repos are skipped, and so are forks and private repos unless you turn them on.

> [!WARNING]
> The dashboard, and the `data` branch of a public repo, are public. That includes traffic figures that GitHub otherwise shows only to people with push access. This matters most for org repos, so check what you put in `OWNERS`.
>
> A Pages site can be made private only by an organization on GitHub Enterprise Cloud. Everywhere else, Pages stays public even when the repo is private. Turn on `INCLUDE_PRIVATE` only in that setup.

## Reading the dashboard

[docs/data.md](docs/data.md) explains gaps, unique visitors, the files on the `data` branch, and how to add visits to your GitHub Pages sites.

If a repo shows an error with status 403, the token usually lacks access: a missing scope, SSO not authorized, or a fine-grained token waiting for approval.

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

## License

[MIT](LICENSE)
