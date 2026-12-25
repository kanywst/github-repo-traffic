#!/usr/bin/env node
// Write synthetic traffic data for local preview (never mixed into data/).
//   node scripts/sample.mjs && DATA_DIR=sample node scripts/build.mjs
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const OUT = process.env.DATA_DIR || "sample";
const DAYS = 200;
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const iso = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

const repos = [
  ["demo-user", "dotfiles", 40, 0.4],
  ["demo-user", "blog", 25, 0.3],
  ["demo-user", "cli-tool", 120, 1.2],
  ["demo-org", "server", 80, 0.8],
  ["demo-org", "web", 60, 0.6],
  ["demo-org", "docs", 30, 0.2],
  ["demo-org", "sdk-js", 15, 0.5],
  ["another-org", "infra", 8, 0.1],
];

await rm(OUT, { recursive: true, force: true });
for (const [owner, name, base, growth] of repos) {
  const rec = { views: {}, clones: {}, stars: {}, referrers: {}, paths: {} };
  let stars = Math.round(base * 2);
  const start = Math.round(rand() * 60);
  for (let n = DAYS - start; n >= 0; n--) {
    const d = iso(n);
    const wk = new Date(d).getUTCDay() % 6 === 0 ? 0.6 : 1;
    const spike = rand() < 0.02 ? 4 + rand() * 6 : 1;
    const count = Math.round(base * wk * spike * (0.6 + rand() * 0.8) * (1 + ((DAYS - n) / DAYS) * growth));
    rec.views[d] = { count, uniques: Math.round(count * (0.25 + rand() * 0.2)) };
    const c = Math.round(count * 0.15 * rand());
    rec.clones[d] = { count: c, uniques: Math.round(c * 0.6) };
    stars += rand() < 0.3 * spike ? Math.ceil(rand() * 3 * spike) : 0;
    rec.stars[d] = stars;
  }
  // one repo skips collection for 3 weeks, to show how a gap renders
  rec.fetches = [];
  for (let n = DAYS - start - 13; n >= 0; n--) if (!(name === "web" && n > 60 && n < 95)) rec.fetches.push(iso(n));
  for (const d of Object.keys(rec.views))
    if (!rec.fetches.some((f) => f >= d && d >= new Date(Date.parse(f) - 13 * 864e5).toISOString().slice(0, 10))) {
      delete rec.views[d];
      delete rec.clones[d];
    }
  const last14 = Object.entries(rec.views).slice(-14);
  rec.rollup = {
    [iso(0)]: {
      views: { count: last14.reduce((a, [, v]) => a + v.count, 0), uniques: Math.round(last14.reduce((a, [, v]) => a + v.uniques, 0) * 0.55) },
      clones: { count: 40, uniques: 18 },
    },
  };
  rec.releases = [];
  for (let n = DAYS - start - 5, v = 1; n > 0; n -= 20 + Math.round(rand() * 40), v++)
    rec.releases.push({ tag: `v0.${v}.0`, date: iso(n), prerelease: false, url: `https://github.com/${owner}/${name}/releases/tag/v0.${v}.0` });
  rec.since = iso(DAYS - start);
  rec.updated = iso(0);
  rec.repo = {
    full_name: `${owner}/${name}`, owner, name, private: name === "infra",
    description: `Sample ${name}`, html_url: `https://github.com/${owner}/${name}`, language: "TypeScript",
  };
  rec.forks = Math.round(base / 5);
  rec.referrers[iso(30)] = [{ referrer: "github.com", count: Math.round(base * 20), uniques: base }];
  rec.referrers[iso(0)] = [
    ["github.com", 0.5], ["Google", 0.25], ["news.ycombinator.com", 0.1], ["reddit.com", 0.06], ["dev.to", 0.04],
  ].map(([referrer, f]) => ({ referrer, count: Math.round(base * 14 * f), uniques: Math.round(base * 3 * f) }));
  rec.paths[iso(0)] = [
    [`/${owner}/${name}`, 0.6], [`/${owner}/${name}/releases`, 0.15], [`/${owner}/${name}/blob/main/README.md`, 0.1],
  ].map(([p, f]) => ({ path: p, title: p, count: Math.round(base * 14 * f), uniques: Math.round(base * 4 * f) }));
  const file = path.join(OUT, owner, `${name}.json`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(rec, null, 1) + "\n");
}
// GoatCounter visits, as collect-pages.mjs writes them: started 45 days ago, two sites
const sites = {};
for (const [name, base] of [["demo-user/blog", 30], ["demo-org/docs", 12]]) {
  sites[name] = {};
  for (let n = 45; n >= 0; n--) sites[name][iso(n)] = Math.round(base * (0.5 + rand()));
}
await writeFile(path.join(OUT, "_pages.json"), JSON.stringify({ since: iso(45), updated: iso(0), sites }, null, 1) + "\n");
console.log(`wrote ${repos.length} sample repos to ${OUT}/`);
