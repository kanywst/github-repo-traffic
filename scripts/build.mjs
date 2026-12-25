#!/usr/bin/env node
// Bundle data/<owner>/<repo>.json into dist/data.json, write shields.io endpoint
// badges for public repos, and copy the static site.
//   DATA_DIR  default: data
//   OUT_DIR   default: dist
//   INCLUDE_PRIVATE  "true" to publish private repos too (default: false, even if
//                    their data was collected earlier)
//   GOATCOUNTER_CODE  optional GoatCounter site code: count the dashboard's own page views

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const DATA_DIR = process.env.DATA_DIR || "data";
const OUT_DIR = process.env.OUT_DIR || "dist";
const INCLUDE_PRIVATE = process.env.INCLUDE_PRIVATE === "true";
const GOATCOUNTER_CODE = process.env.GOATCOUNTER_CODE || "";

// data/<owner>/<repo>.json only. Repo names may start with "." or "_" (.github);
// owner logins never do, so skipping dot-dirs only drops .git.
async function* walk(dir) {
  for (const o of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!o.isDirectory() || o.name.startsWith(".")) continue;
    for (const f of await readdir(path.join(dir, o.name), { withFileTypes: true }))
      if (f.isFile() && f.name.endsWith(".json")) yield path.join(dir, o.name, f.name);
  }
}

const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

// Each fetch returns the 14 days ending on the fetch day; merge into covered intervals.
function coverage(fetches = [], since, updated) {
  const spans = fetches.length ? fetches.map((f) => [addDays(f, -13), f]) : since ? [[since, updated]] : [];
  spans.sort((a, b) => a[0].localeCompare(b[0]));
  const out = [];
  for (const [a, b] of spans) {
    const last = out.at(-1);
    if (last && a <= addDays(last[1], 1)) last[1] = b > last[1] ? b : last[1];
    else out.push([a, b]);
  }
  return out;
}

// Referrer/path snapshots are rolling 14-day rollups: never sum them across days.
// Keep the latest window plus when each entry first appeared and its best window.
function foldSnapshots(snaps = {}, key) {
  const dates = Object.keys(snaps).sort();
  const hist = new Map();
  for (const d of dates)
    for (const it of snaps[d]) {
      const k = it[key];
      const h = hist.get(k) || { first_seen: d, peak: 0, peak_date: d };
      if (it.count > h.peak) Object.assign(h, { peak: it.count, peak_date: d });
      hist.set(k, h);
    }
  const latest = dates.length ? snaps[dates.at(-1)] : [];
  return latest.map((it) => ({ ...it, ...hist.get(it[key]) }));
}

let raw = null;
try {
  raw = JSON.parse(await readFile(path.join(DATA_DIR, "_status.json"), "utf8"));
} catch {}
// Publish only what the last collection selected: files left behind by repos that
// were excluded, dropped from OWNERS, archived or lost stay out of the site.
// (No list = old data or sample data: publish everything.)
const active = Array.isArray(raw?.active) ? new Set(raw.active) : null;
// repos in scope whose errors may be shown even though their file is not published
const inScope = active && new Set([...active, ...(Array.isArray(raw.held) ? raw.held : [])]);

const repos = [];
for await (const file of walk(DATA_DIR)) {
  let rec;
  try {
    rec = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    console.warn(`skip ${file}: ${e.message}`); // one bad file must not take the site down
    continue;
  }
  if (!rec.repo) continue;
  if (rec.repo.private && !INCLUDE_PRIVATE) continue;
  if (active && !active.has(rec.repo.full_name)) continue;
  // a 14-day rollup is only current if it came from the latest fetch
  const lastFetch = rec.collected || rec.fetches?.at(-1) || rec.updated;
  const rollup = rec.rollup?.[lastFetch] ?? null;
  repos.push({
    ...rec.repo,
    since: rec.since,
    updated: rec.updated,
    covered: rec.covered || coverage(rec.fetches, rec.since, rec.updated),
    first_fetch: rec.fetches?.[0] || rec.updated,
    forks: rec.forks,
    views: rec.views,
    clones: rec.clones,
    stars: rec.stars,
    rollup,
    releases: rec.releases || [],
    referrers: foldSnapshots(rec.referrers, "referrer"),
    paths: foldSnapshots(rec.paths, "path"),
  });
}
repos.sort((a, b) => a.full_name.localeCompare(b.full_name));

// Optional GoatCounter visits of the repos' Pages sites, for published repos only.
let pages = null;
try {
  const p = JSON.parse(await readFile(path.join(DATA_DIR, "_pages.json"), "utf8"));
  const published = new Set(repos.map((r) => r.full_name));
  pages = { since: p.since, updated: p.updated, sites: Object.fromEntries(Object.entries(p.sites).filter(([n]) => published.has(n))) };
} catch (e) {
  if (e.code !== "ENOENT") console.warn(`skip _pages.json: ${e.message}`);
}

// Only fields that describe what is published; never the active list or the
// errors of repos outside the last collection's scope.
const status = raw
  ? {
      collected: raw.collected,
      viewer: raw.viewer ?? null,
      repos: repos.length,
      errors: (Array.isArray(raw.errors) ? raw.errors : []).filter((e) => (INCLUDE_PRIVATE || !e.private) && (!inScope || inScope.has(e.repo))),
    }
  : null;

await rm(OUT_DIR, { recursive: true, force: true });
await mkdir(OUT_DIR, { recursive: true });
await cp("site", OUT_DIR, { recursive: true });
await writeFile(path.join(OUT_DIR, "data.json"), JSON.stringify({ generated: new Date().toISOString(), status, repos, pages }));

// Bundle the owner's avatar so visitors' browsers never call a third party.
if (status?.viewer?.avatar_url) {
  try {
    const u = new URL(status.viewer.avatar_url);
    u.searchParams.set("s", "160");
    const res = await fetch(u);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await writeFile(path.join(OUT_DIR, "avatar.png"), Buffer.from(await res.arrayBuffer()));
    status.viewer.avatar = "avatar.png";
    // favicon + header image point at the avatar from the first paint
    const indexPath = path.join(OUT_DIR, "index.html");
    const html = (await readFile(indexPath, "utf8"))
      .replace('<link rel="icon" href="icon.svg" type="image/svg+xml">', '<link rel="icon" href="avatar.png" type="image/png">\n<link rel="apple-touch-icon" href="avatar.png">')
      .replace('<img src="icon.svg" alt="" width="48" height="48" id="avatar">', '<img src="avatar.png" alt="" width="48" height="48" id="avatar" class="avatar">');
    await writeFile(indexPath, html);
    await writeFile(path.join(OUT_DIR, "data.json"), JSON.stringify({ generated: new Date().toISOString(), status, repos, pages }));
  } catch (e) {
    console.warn(`avatar: ${e.message}`);
  }
}

// Off unless set, so a copy of this template never reports to someone else's account.
// The host goes into the path so several sites can share one GoatCounter account.
if (GOATCOUNTER_CODE) {
  if (!/^[a-z0-9-]+$/i.test(GOATCOUNTER_CODE)) throw new Error("GOATCOUNTER_CODE must be the site code only, e.g. my-code");
  const indexPath = path.join(OUT_DIR, "index.html");
  const tag = `<script>window.goatcounter = { path: (p) => location.host + p };</script>
<script async data-goatcounter="https://${GOATCOUNTER_CODE}.goatcounter.com/count" src="https://gc.zgo.at/count.v5.js" integrity="sha384-atnOLvQb9t+jTSipvd75X2yginT4PjVbqDdlJAmxMm+wYElFmeR6EmLP5bYeoRVQ" crossorigin="anonymous"></script>
</head>`;
  await writeFile(indexPath, (await readFile(indexPath, "utf8")).replace("</head>", () => tag));
}

// https://shields.io/badges/endpoint-badge - public repos only.
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
let badges = 0;
for (const r of repos) {
  if (r.private || !r.rollup) continue;
  const dir = path.join(OUT_DIR, "badges", r.owner, r.name);
  await mkdir(dir, { recursive: true });
  for (const [kind, label] of [["views", "views (14d)"], ["clones", "clones (14d)"]]) {
    const body = { schemaVersion: 1, label, message: compact.format(r.rollup[kind].count), color: "blue" };
    await writeFile(path.join(dir, `${kind}.json`), JSON.stringify(body));
  }
  badges++;
}
console.log(`built ${OUT_DIR}/ with ${repos.length} repos, ${badges} badge sets`);
