#!/usr/bin/env node
// Bundle data/<owner>/<repo>.json into dist/data.json, write shields.io endpoint
// badges for public repos, and copy the static site.
//   DATA_DIR  default: data
//   OUT_DIR   default: dist
//   INCLUDE_PRIVATE  "true" to publish private repos too (default: false, even if
//                    their data was collected earlier)

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const DATA_DIR = process.env.DATA_DIR || "data";
const OUT_DIR = process.env.OUT_DIR || "dist";
const INCLUDE_PRIVATE = process.env.INCLUDE_PRIVATE === "true";

async function* walk(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith(".json") && !e.name.startsWith("_")) yield p;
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

const repos = [];
for await (const file of walk(DATA_DIR)) {
  const rec = JSON.parse(await readFile(file, "utf8"));
  if (!rec.repo) continue;
  if (rec.repo.private && !INCLUDE_PRIVATE) continue;
  const rollDates = Object.keys(rec.rollup || {}).sort();
  repos.push({
    ...rec.repo,
    since: rec.since,
    updated: rec.updated,
    covered: coverage(rec.fetches, rec.since, rec.updated),
    first_fetch: rec.fetches?.[0] || rec.updated,
    forks: rec.forks,
    views: rec.views,
    clones: rec.clones,
    stars: rec.stars,
    rollup: rollDates.length ? rec.rollup[rollDates.at(-1)] : null,
    releases: rec.releases || [],
    referrers: foldSnapshots(rec.referrers, "referrer"),
    paths: foldSnapshots(rec.paths, "path"),
  });
}
repos.sort((a, b) => a.full_name.localeCompare(b.full_name));

let status = null;
try {
  status = JSON.parse(await readFile(path.join(DATA_DIR, "_status.json"), "utf8"));
  // never leak names of private repos this build does not publish
  status.errors = status.errors.filter((e) => INCLUDE_PRIVATE || !e.private);
} catch {}

await rm(OUT_DIR, { recursive: true, force: true });
await mkdir(OUT_DIR, { recursive: true });
await cp("site", OUT_DIR, { recursive: true });
await writeFile(path.join(OUT_DIR, "data.json"), JSON.stringify({ generated: new Date().toISOString(), status, repos }));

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
    await writeFile(path.join(OUT_DIR, "data.json"), JSON.stringify({ generated: new Date().toISOString(), status, repos }));
  } catch (e) {
    console.warn(`avatar: ${e.message}`);
  }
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
