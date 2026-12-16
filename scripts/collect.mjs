#!/usr/bin/env node
// Collect GitHub traffic (views, clones, referrers, paths) and star counts for
// every selected repo the token can push to, and merge them into
// data/<owner>/<repo>.json.
//
// GitHub keeps only the last 14 days of traffic, so this has to run at least
// every ~13 days (daily via Actions) to build a continuous history.
//
// Env:
//   GITHUB_TOKEN      classic PAT with `public_repo` + `read:org` (`repo` only if
//                     INCLUDE_PRIVATE), or a fine-grained token for one owner
//   OWNERS            comma list of users/orgs to collect. Empty: only the
//                     token owner's own repos. "*": every owner you can push to.
//   INCLUDE_PRIVATE   "true" to collect private repos too (default: false).
//                     Refused when running in a public GitHub repository.
//   INCLUDE_FORKS     "true" to collect forks too (default: false)
//   EXCLUDE           optional, comma list of owner/repo to skip
//   DATA_DIR          default: data

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
if (!token) {
  console.error("GITHUB_TOKEN is not set");
  process.exit(1);
}

const list = (v) =>
  (v || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
const OWNERS_RAW = list(process.env.OWNERS);
const EXCLUDE = new Set(list(process.env.EXCLUDE));
const INCLUDE_PRIVATE = process.env.INCLUDE_PRIVATE === "true";
const INCLUDE_FORKS = process.env.INCLUDE_FORKS === "true";
const DATA_DIR = process.env.DATA_DIR || "data";
const API = process.env.GITHUB_API_URL || "https://api.github.com";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const utcDay = () => new Date().toISOString().slice(0, 10);
let pauseUntil = 0; // shared by every worker: one rate-limit hit pauses them all

// GET with the retry rules GitHub documents for REST rate limits:
// honor retry-after, wait for x-ratelimit-reset when remaining is 0, otherwise back off >= 1 min.
// https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api
async function gh(url) {
  for (let attempt = 0; ; attempt++) {
    const wait = pauseUntil - Date.now();
    if (wait > 0) await sleep(wait);
    let res;
    try {
      res = await fetch(url.startsWith("http") ? url : API + url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "github-repo-traffic",
        },
      });
    } catch (e) {
      if (attempt < 3) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      throw e;
    }
    if (res.ok) return { body: await res.json(), headers: res.headers };
    const text = await res.text();
    const retryAfter = Number(res.headers.get("retry-after"));
    const remaining = res.headers.get("x-ratelimit-remaining");
    const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    const limited =
      res.status === 429 ||
      (res.status === 403 && (retryAfter > 0 || remaining === "0" || /rate limit/i.test(text)));
    if (limited) {
      const ms = retryAfter > 0 ? retryAfter * 1000 : remaining === "0" && reset ? reset - Date.now() + 1000 : 60_000 * 2 ** attempt;
      if (attempt < 3 && ms <= 5 * 60_000) {
        pauseUntil = Math.max(pauseUntil, Date.now() + ms);
        continue;
      }
    } else if (res.status >= 500 && attempt < 3) {
      await sleep(2000 * (attempt + 1));
      continue;
    }
    const err = new Error(`${res.status} ${url}: ${text.slice(0, 200)}`);
    // a rate-limited 403 is not "no push access"; keep the UI's meaning of 403
    err.status = limited ? 429 : res.status;
    throw err;
  }
}

function selected(r, owners) {
  const full = r.full_name.toLowerCase();
  if (EXCLUDE.has(full)) return false;
  if (owners && !owners.includes(r.owner.login.toLowerCase())) return false;
  if (r.private && !INCLUDE_PRIVATE) return false;
  if (r.fork && !INCLUDE_FORKS) return false;
  if (r.archived) return false;
  return Boolean(r.permissions?.push || r.permissions?.admin);
}

async function listRepos(owners) {
  const repos = [];
  let url = "/user/repos?affiliation=owner,organization_member&per_page=100";
  while (url) {
    const { body, headers } = await gh(url);
    repos.push(...body);
    const next = /<([^>]+)>;\s*rel="next"/.exec(headers.get("link") || "");
    url = next ? next[1] : null;
  }
  return repos.filter((r) => selected(r, owners));
}

// data/<owner>/<repo>.json only; owner logins never start with "." (skips .git)
async function dataFiles() {
  const out = [];
  for (const o of await readdir(DATA_DIR, { withFileTypes: true }).catch(() => [])) {
    if (!o.isDirectory() || o.name.startsWith(".")) continue;
    for (const f of await readdir(path.join(DATA_DIR, o.name), { withFileTypes: true }))
      if (f.isFile() && f.name.endsWith(".json")) out.push(path.join(DATA_DIR, o.name, f.name));
  }
  return out;
}

const fileFor = (fullName) => {
  const [owner, name] = fullName.split("/");
  return path.join(DATA_DIR, owner, `${name}.json`);
};

async function readRec(file) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return {};
    // never overwrite history we could not read
    throw new Error(`${path.relative(DATA_DIR, file)}: ${e.message}`); // published in status: no runner paths
  }
}

async function writeRec(file, rec) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file + ".tmp", JSON.stringify(rec, null, 1) + "\n");
  await rename(file + ".tmp", file);
}

const day = (ts) => ts.slice(0, 10);
const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

function mergeIntervals(spans) {
  const out = [];
  for (const [a, b] of [...spans].sort((x, y) => x[0].localeCompare(y[0]))) {
    const last = out.at(-1);
    if (last && a <= addDays(last[1], 1)) last[1] = b > last[1] ? b : last[1];
    else out.push([a, b]);
  }
  return out;
}

// Records written before `covered` existed: assume each fetch covered the 14 days ending on it.
const legacyCoverage = (rec) =>
  rec.covered || mergeIntervals((rec.fetches || []).map((f) => [addDays(f, -13), f]));

function mergeSeries(store, items) {
  for (const { timestamp, count, uniques } of items) {
    const d = day(timestamp);
    const prev = store[d];
    // A later fetch of the same UTC day is at least as complete as an earlier one.
    store[d] = prev
      ? { count: Math.max(prev.count, count), uniques: Math.max(prev.uniques, uniques) }
      : { count, uniques };
  }
}

// Fold one record's history into another (used when a repo was renamed or transferred).
function mergeRec(into, from) {
  for (const k of ["views", "clones"]) {
    into[k] ||= {};
    for (const [d, v] of Object.entries(from[k] || {})) mergeSeries(into[k], [{ timestamp: d, ...v }]);
  }
  for (const k of ["stars", "referrers", "paths", "rollup"]) into[k] = { ...(from[k] || {}), ...(into[k] || {}) };
  into.covered = mergeIntervals([...legacyCoverage(from), ...legacyCoverage(into)]);
  into.fetches = [...new Set([...(from.fetches || []), ...(into.fetches || [])])].sort();
  if (from.since && (!into.since || from.since < into.since)) into.since = from.since;
  const rel = new Map([...(from.releases || []), ...(into.releases || [])].map((r) => [r.tag, r]));
  into.releases = [...rel.values()].sort((a, b) => a.date.localeCompare(b.date));
  return into;
}

async function collect(repo) {
  const file = fileFor(repo.full_name);
  const rec = await readRec(file);
  // reconcile could not move another repo's history out of this file: never adopt it
  if (rec.repo?.id && rec.repo.id !== repo.id)
    throw Object.assign(new Error(`${repo.full_name}.json still holds another repo (id ${rec.repo.id}); retrying next run`), { held: true });
  for (const k of ["views", "clones", "stars", "referrers", "paths", "rollup"]) rec[k] ||= {};
  rec.fetches ||= [];
  const base = `/repos/${repo.full_name}/traffic`;
  const [views, clones, referrers, paths, releases] = await Promise.all([
    gh(`${base}/views?per=day`),
    gh(`${base}/clones?per=day`),
    gh(`${base}/popular/referrers`),
    gh(`${base}/popular/paths`),
    gh(`/repos/${repo.full_name}/releases?per_page=30`).catch(() => ({ body: [] })),
  ]);
  // the day the responses describe: taken after fetching, so a run that crosses
  // UTC midnight records the window it actually got
  const today = utcDay();

  mergeSeries(rec.views, views.body.views);
  mergeSeries(rec.clones, clones.body.clones);
  // Coverage = the days the API actually returned (it lists zero days too, and the
  // window may or may not include today). Days outside every window are gaps, not zeros.
  const got = [...views.body.views, ...clones.body.clones].map((v) => day(v.timestamp)).sort();
  rec.covered = legacyCoverage(rec);
  if (got.length) rec.covered = mergeIntervals([...rec.covered, [got[0], got.at(-1)]]);
  rec.since = rec.covered[0]?.[0] ?? rec.since;
  rec.updated = rec.covered.at(-1)?.[1] ?? rec.updated; // last day with data (may be partial)
  rec.collected = today;
  if (!rec.fetches.includes(today)) rec.fetches.push(today);
  rec.fetches.sort();
  // True 14-day uniques (deduplicated by GitHub) - the daily uniques cannot be summed into this.
  rec.rollup[today] = {
    views: { count: views.body.count, uniques: views.body.uniques },
    clones: { count: clones.body.count, uniques: clones.body.uniques },
  };
  const rel = new Map((rec.releases || []).map((r) => [r.tag, r]));
  for (const r of releases.body) {
    if (r.draft || !r.published_at) continue;
    rel.set(r.tag_name, { tag: r.tag_name, date: day(r.published_at), prerelease: r.prerelease, url: r.html_url });
  }
  rec.releases = [...rel.values()].sort((a, b) => a.date.localeCompare(b.date));
  rec.repo = {
    id: repo.id,
    full_name: repo.full_name,
    owner: repo.owner.login,
    name: repo.name,
    private: repo.private,
    fork: repo.fork,
    description: repo.description,
    html_url: repo.html_url,
    language: repo.language,
  };
  rec.stars[today] = repo.stargazers_count;
  rec.forks = repo.forks_count;
  // Referrers and paths are 14-day rollups; keep one snapshot per collection day.
  rec.referrers[today] = referrers.body.map(({ referrer, count, uniques }) => ({ referrer, count, uniques }));
  rec.paths[today] = paths.body.map(({ path: p, title, count, uniques }) => ({ path: p, title, count, uniques }));

  for (const k of ["views", "clones", "stars", "referrers", "paths", "rollup"]) rec[k] = sortKeys(rec[k]);
  await writeRec(file, rec);
}

// Files of repos this run did not select: follow renames/transfers into the new
// file, delete what must not stay published (gone, or private while private repos
// are off), and leave the rest for build.mjs to skip (it publishes only `active`).
async function reconcile(selectedRepos) {
  for (const file of await dataFiles()) {
    try {
      await reconcileFile(file, selectedRepos);
    } catch (e) {
      console.warn(`reconcile ${file}: ${e.message}`); // never lose this run's collection over one file
    }
  }
}

async function reconcileFile(file, selectedRepos) {
  const byName = new Map(selectedRepos.map((r) => [r.full_name, r]));
  const byId = new Map(selectedRepos.map((r) => [r.id, r]));
  let rec;
  try {
    rec = JSON.parse(await readFile(file, "utf8"));
  } catch {
    return; // unreadable: collect() reports it if the repo is still selected
  }
  const name = rec.repo?.full_name;
  if (!name) return;
  // Same name and (when known) same id: this file belongs to a selected repo.
  // A different id means the old repo moved away and a new one took its name.
  const same = byName.get(name);
  if (same && (!rec.repo.id || same.id === rec.repo.id)) return;
  let live = rec.repo.id ? byId.get(rec.repo.id) : null;
  if (!live) {
    try {
      live = (await gh(`/repos/${name}`)).body; // follows rename/transfer redirects
    } catch (e) {
      if (e.status === 404) {
        await rm(file);
        console.log(`removed ${name} (gone or not visible to this token)`);
      }
      return; // 5xx / rate limit: leave it for the next run
    }
  }
  if ((same && live.id === same.id) || (rec.repo.id && live.id !== rec.repo.id && byName.has(live.full_name))) {
    // The old repo is out of scope and its name now belongs to another repo:
    // its history must not be merged into the newcomer's.
    await rm(file);
    console.log(`removed ${name} (old history; the name now belongs to another repo)`);
  } else if (live.private && !INCLUDE_PRIVATE) {
    await rm(file);
    console.log(`removed ${name} (now private)`);
  } else if (live.full_name !== name && byName.has(live.full_name)) {
    const target = fileFor(live.full_name);
    const [a, b] = await Promise.all([stat(file), stat(target).catch(() => null)]);
    if (b && a.ino === b.ino && a.dev === b.dev) return; // case-only rename on a case-insensitive FS: one file
    const t = await readRec(target);
    // a file another repo left at the new name is not this repo's history
    const other = t.repo?.id && t.repo.id !== live.id ? t : null;
    await writeRec(target, mergeRec(other ? {} : t, rec));
    await rm(file);
    console.log(`merged ${name} -> ${live.full_name}`);
    // that repo was renamed too (still selected): carry its history to its new name now
    const moved = other && byId.get(other.repo.id);
    if (moved) {
      const dest = fileFor(moved.full_name);
      await writeRec(dest, mergeRec(await readRec(dest), other));
      console.log(`merged ${other.repo.full_name} -> ${moved.full_name}`);
    }
  }
}

// Publishing private repos from a public repository would expose them; refuse.
if (INCLUDE_PRIVATE && process.env.GITHUB_REPOSITORY) {
  const self = await gh(`/repos/${process.env.GITHUB_REPOSITORY}`).catch(() => null);
  if (!self || !self.body.private) {
    console.error("INCLUDE_PRIVATE=true is refused: this repository is public (or not readable), so its data branch and Pages would publish private repos.");
    process.exit(1);
  }
}

// Whose dashboard this is: shown in the header (avatar is bundled at build time).
const viewer = await gh("/user")
  .then(({ body }) => ({ login: body.login, name: body.name, avatar_url: body.avatar_url, html_url: body.html_url }))
  .catch(() => null);
if (!OWNERS_RAW.length && !viewer) {
  console.error("GET /user failed, so the token owner (the default OWNERS) is unknown. Set OWNERS or rerun.");
  process.exit(1);
}
const owners = OWNERS_RAW.includes("*") ? null : OWNERS_RAW.length ? OWNERS_RAW : viewer ? [viewer.login.toLowerCase()] : [];
const repos = await listRepos(owners);
console.log(`collecting ${repos.length} repos`);
// Renames first, so a new repo that took an old name never inherits the old history.
await reconcile(repos);
let failed = 0;
const errors = [];
const held = new Set();
// Small worker pool: traffic endpoints are cheap but secondary rate limits bite on bursts.
const queue = [...repos];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let r; (r = queue.shift()); ) {
      try {
        await collect(r);
        console.log(`ok   ${r.full_name}`);
      } catch (e) {
        failed++;
        if (e.held) held.add(r.full_name); // the file is another repo's history: do not publish it
        errors.push({ repo: r.full_name, private: r.private, status: e.status ?? null, message: e.message.slice(0, 200) });
        console.warn(`fail ${r.full_name}: ${e.message}`);
      }
    }
  }),
);
errors.sort((a, b) => a.repo.localeCompare(b.repo));
await mkdir(DATA_DIR, { recursive: true });
await writeRec(path.join(DATA_DIR, "_status.json"), {
  collected: utcDay(),
  viewer,
  repos: repos.length,
  active: repos.map((r) => r.full_name).filter((n) => !held.has(n)).sort(),
  held: [...held].sort(), // selected, but not published this run (its errors still are)
  errors,
});
console.log(`done: ${repos.length - failed} ok, ${failed} failed`);
if (repos.length && failed === repos.length) process.exit(1);
