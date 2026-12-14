#!/usr/bin/env node
// Collect GitHub traffic (views, clones, referrers, paths) and star counts for
// every repo the token can push to, and merge them into data/<owner>/<repo>.json.
//
// GitHub keeps only the last 14 days of traffic, so this has to run at least
// every ~13 days (daily via Actions) to build a continuous history.
//
// Env:
//   GITHUB_TOKEN      classic PAT with `repo` (+ `read:org`), or a fine-grained
//                     token with Administration: read on the target repos
//   OWNERS            optional, comma list of users/orgs to keep (default: all)
//   INCLUDE_PRIVATE   "true" to collect private repos too (default: false)
//   INCLUDE_FORKS     "true" to collect forks too (default: false)
//   EXCLUDE           optional, comma list of owner/repo to skip
//   DATA_DIR          default: data

import { mkdir, readFile, writeFile } from "node:fs/promises";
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
const OWNERS = list(process.env.OWNERS);
const EXCLUDE = new Set(list(process.env.EXCLUDE));
const INCLUDE_PRIVATE = process.env.INCLUDE_PRIVATE === "true";
const INCLUDE_FORKS = process.env.INCLUDE_FORKS === "true";
const DATA_DIR = process.env.DATA_DIR || "data";
const API = process.env.GITHUB_API_URL || "https://api.github.com";

async function gh(url) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url.startsWith("http") ? url : API + url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "github-repo-traffic",
      },
    });
    if (res.ok) return { body: await res.json(), headers: res.headers };
    const retryable = res.status >= 500 || res.status === 429;
    if (retryable && attempt < 3) {
      await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      continue;
    }
    const err = new Error(`${res.status} ${url}: ${(await res.text()).slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }
}

async function listRepos() {
  const repos = [];
  let url = "/user/repos?affiliation=owner,organization_member&per_page=100";
  while (url) {
    const { body, headers } = await gh(url);
    repos.push(...body);
    const next = /<([^>]+)>;\s*rel="next"/.exec(headers.get("link") || "");
    url = next ? next[1] : null;
  }
  return repos.filter((r) => {
    const full = r.full_name.toLowerCase();
    if (EXCLUDE.has(full)) return false;
    if (OWNERS.length && !OWNERS.includes(r.owner.login.toLowerCase())) return false;
    if (r.private && !INCLUDE_PRIVATE) return false;
    if (r.fork && !INCLUDE_FORKS) return false;
    if (r.archived) return false;
    return r.permissions?.push || r.permissions?.admin;
  });
}

const day = (ts) => ts.slice(0, 10);
const today = new Date().toISOString().slice(0, 10);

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

const sortKeys = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

async function collect(repo) {
  const file = path.join(DATA_DIR, repo.owner.login, `${repo.name}.json`);
  let rec;
  try {
    rec = JSON.parse(await readFile(file, "utf8"));
  } catch {
    rec = {};
  }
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

  mergeSeries(rec.views, views.body.views);
  mergeSeries(rec.clones, clones.body.clones);
  // Days before the first fetch's 14-day window are unknown, not zero.
  const windowStart = new Date(Date.now() - 13 * 864e5).toISOString().slice(0, 10);
  rec.since = rec.since && rec.since < windowStart ? rec.since : windowStart;
  rec.updated = today;
  // Each fetch covers [today-13, today]; days outside every window are gaps, not zeros.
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
    full_name: repo.full_name,
    owner: repo.owner.login,
    name: repo.name,
    private: repo.private,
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
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(rec, null, 1) + "\n");
}

// Whose dashboard this is: shown in the header (avatar is bundled at build time).
const viewer = await gh("/user")
  .then(({ body }) => ({ login: body.login, name: body.name, avatar_url: body.avatar_url, html_url: body.html_url }))
  .catch(() => null);
const repos = await listRepos();
console.log(`collecting ${repos.length} repos`);
let failed = 0;
const errors = [];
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
        errors.push({ repo: r.full_name, private: r.private, status: e.status ?? null, message: e.message.slice(0, 200) });
        console.warn(`fail ${r.full_name}: ${e.message}`);
      }
    }
  }),
);
errors.sort((a, b) => a.repo.localeCompare(b.repo));
await mkdir(DATA_DIR, { recursive: true });
await writeFile(
  path.join(DATA_DIR, "_status.json"),
  JSON.stringify({ collected: today, viewer, repos: repos.length, errors }, null, 1) + "\n",
);
console.log(`done: ${repos.length - failed} ok, ${failed} failed`);
if (repos.length && failed === repos.length) process.exit(1);
