#!/usr/bin/env node
// Optional: collect GitHub Pages visits from GoatCounter into data/_pages.json.
// GitHub has no traffic API for Pages sites; it only counts views of the repo on github.com.
//
// Every site reports to one GoatCounter account with its host in the path, e.g.
// "/me.github.io/my-repo/docs/". Anyone can send any path to that endpoint, and the data
// branch is usually public, so paths are never stored: only a daily total per collected repo.
//
// Env:
//   GOATCOUNTER_CODE    site code (https://<code>.goatcounter.com)
//   GOATCOUNTER_TOKEN   API token with the "Read statistics" permission. Empty: do nothing.
//   DATA_DIR            default: data. Run after collect.mjs: it reads the repo list from _status.json.

import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const { GOATCOUNTER_CODE: code, GOATCOUNTER_TOKEN: token } = process.env;
const DATA_DIR = process.env.DATA_DIR || "data";
if (!token) {
  console.log("GOATCOUNTER_TOKEN is not set: skipping Pages visits");
  process.exit(0);
}
if (!/^[a-z0-9-]+$/i.test(code || "")) {
  console.error("GOATCOUNTER_CODE must be the site code only, e.g. my-code");
  process.exit(1);
}
const API = process.env.GOATCOUNTER_API_URL || `https://${code}.goatcounter.com`;
const FIRST_RUN_DAYS = 90;
const REFETCH_DAYS = 3; // late hits and the partial last day

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);

async function get(url) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API + url, { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } });
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await sleep(1000 * Math.max(Number(res.headers.get("x-rate-limit-reset")) || 0, 2 ** attempt));
      continue;
    }
    throw new Error(`GoatCounter answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

const file = path.join(DATA_DIR, "_pages.json");
const active = JSON.parse(await readFile(path.join(DATA_DIR, "_status.json"), "utf8")).active;
const byLower = new Map(active.map((n) => [n.toLowerCase(), n]));
let old = null;
try {
  old = JSON.parse(await readFile(file, "utf8"));
} catch (e) {
  if (e.code !== "ENOENT") throw e; // never overwrite history we could not read
}

// "/owner.github.io/repo/page" -> "owner/repo"; anything else on that host is the owner's root site
function repoFor(p) {
  const [, host = "", seg = ""] = p.toLowerCase().split(/[/?#]/);
  const owner = /^([a-z0-9-]+)\.github\.io$/.exec(host)?.[1];
  return owner ? byLower.get(`${owner}/${seg}`) || byLower.get(`${owner}/${host}`) : undefined;
}

const today = new Date().toISOString().slice(0, 10);
const from = old ? addDays(old.updated, -REFETCH_DAYS) : addDays(today, -FIRST_RUN_DAYS);
const fresh = {};
let paths = 0;
// One request per UTC day: the API groups days in the account's time zone, while `count` is the
// total between start and end, so this keeps the days in step with GitHub's.
for (let day = from; day <= today; day = addDays(day, 1)) {
  const seen = [];
  for (let more = true; more; ) {
    const skip = seen.length ? `&exclude_paths=${seen.join(",")}` : "";
    const page = await get(`/api/v0/stats/hits?start=${day}T00:00:00Z&end=${day}T23:00:00Z&limit=100${skip}`);
    for (const h of page.hits || []) {
      seen.push(h.path_id);
      const repo = h.event ? undefined : repoFor(h.path);
      if (repo && h.count) (fresh[repo] ||= {})[day] = (fresh[repo][day] || 0) + h.count;
    }
    more = page.more && page.hits.length > 0;
    await sleep(300); // 4 requests a second
  }
  paths += seen.length;
}

const sites = {};
for (const [repo, days] of Object.entries(old?.sites || {}))
  sites[repo] = Object.fromEntries(Object.entries(days).filter(([d]) => d < from));
for (const [repo, days] of Object.entries(fresh)) sites[repo] = { ...sites[repo], ...days };
const firstDay = Object.values(sites).flatMap((d) => Object.keys(d)).sort()[0];
const out = {
  since: firstDay && !(old?.since < firstDay) ? firstDay : old?.since ?? null, // counting began with the first visit, not with the first query
  updated: today,
  sites: Object.fromEntries(
    Object.entries(sites)
      .filter(([, d]) => Object.keys(d).length)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([r, d]) => [r, Object.fromEntries(Object.entries(d).sort(([a], [b]) => a.localeCompare(b)))]),
  ),
};
await writeFile(file + ".tmp", JSON.stringify(out, null, 1) + "\n");
await rename(file + ".tmp", file);
console.log(`pages: ${paths} paths, ${Object.keys(out.sites).length} sites, from ${from}`);
