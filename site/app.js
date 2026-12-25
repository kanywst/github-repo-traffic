// Repo traffic dashboard. Plain DOM + SVG, no dependencies.
// Every string from data.json goes into the DOM through textContent.

const SVGNS = "http://www.w3.org/2000/svg";
const PALETTE = ["--series-1", "--series-2", "--series-3", "--series-4", "--series-5", "--series-6", "--series-7", "--series-8"];
const TOP_REPOS = 8; // colored lines; every other repo is drawn as its own thin gray line
const TOOLTIP_ROWS = 10;
const fmt = new Intl.NumberFormat("en-US");
const fmtCompact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const fmtPct = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" });
const fmtMD = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const fmtMDY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const fmtFull = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", weekday: "short", timeZone: "UTC" });
const DAY_MS = 864e5;

const RANGES = [14, 30, 90, 365, 0];
const DEFAULTS = { days: 30, offset: 0, owner: "", repo: "", gran: "day", compare: false, scale: "own" };
const state = { ...DEFAULTS, sortKey: "views", sortDir: -1 };
let DATA = null;
let LAST = ""; // last collected UTC day; that day is still partial
let FIRST = ""; // first covered day across all repos

// ---------- helpers ----------
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, text) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (text != null) n.textContent = text;
  return n;
};
const sv = (tag, attrs = {}) => {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const cssVar = (name) => getComputedStyle(document.body).getPropertyValue(name).trim();
const toDate = (d) => new Date(d + "T00:00:00Z");
const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);
const dateRange = (a, b) => {
  const out = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
};
// localStorage throws when site data is blocked; a preference must never break the page
const prefMem = new Map(); // this visit's choices, kept when storage is blocked
const pref = {
  get: (k) => {
    if (prefMem.has(k)) return prefMem.get(k);
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    prefMem.set(k, v);
    try {
      localStorage.setItem(k, v);
    } catch {}
  },
};
const weekStart = (d) => addDays(d, -((toDate(d).getUTCDay() + 6) % 7));
const sum = (arr) => arr.reduce((a, v) => a + (v ?? 0), 0);
const maxOf = (arr, floor = -Infinity) => arr.reduce((m, v) => (v != null && v > m ? v : m), floor);
const hasAny = (arr) => arr.some((v) => v != null);
const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const pctChange = (cur, prev) => (prev == null ? null : prev === 0 ? (cur === 0 ? 0 : null) : (cur - prev) / prev);
function downloadCSV(name, rows) {
  const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v ?? ""));
  const blob = new Blob([rows.map((r) => r.map(esc).join(",")).join("\n") + "\n"], { type: "text/csv" });
  const a = el("a", { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- data shaping ----------
const covered = (repo, d) => repo.covered.some(([a, b]) => d >= a && d <= b);
function dailySeries(repo, kind, field, dates) {
  const store = repo[kind] || {};
  return dates.map((d) => (covered(repo, d) ? store[d]?.[field] ?? 0 : null));
}
function starSeries(repo, dates) {
  const snaps = Object.keys(repo.stars || {}).sort();
  let i = 0;
  let last = null;
  return dates.map((d) => {
    while (i < snaps.length && snaps[i] <= d) last = repo.stars[snaps[i++]];
    return snaps.length && d >= snaps[0] ? last : null;
  });
}
function sumSeries(list, n) {
  const out = new Array(n).fill(null);
  for (const s of list)
    s.forEach((v, i) => {
      if (v != null) out[i] = (out[i] ?? 0) + v;
    });
  return out;
}
// Daily -> display buckets. "sum" for counts, "last" for snapshots (stars).
function bucket(dates, values, how = "sum") {
  if (state.gran === "day") return { labels: dates, values, groups: dates.map((_, i) => [i]) };
  const labels = [];
  const groups = [];
  dates.forEach((d, i) => {
    const w = weekStart(d);
    if (labels.at(-1) !== w) {
      labels.push(w);
      groups.push([]);
    }
    groups.at(-1).push(i);
  });
  const vals = groups.map((g) => {
    const vs = g.map((i) => values[i]);
    if (!hasAny(vs)) return null;
    return how === "last" ? vs.filter((v) => v != null).at(-1) : sum(vs);
  });
  return { labels, values: vals, groups };
}

function windowFor(days, offset) {
  if (!days) return { start: FIRST, end: LAST };
  const end = addDays(LAST, -offset * days);
  return { start: addDays(end, -(days - 1)), end };
}
function selection() {
  const repos = DATA.repos.filter(
    (r) => (!state.owner || r.owner === state.owner) && (!state.repo || r.full_name === state.repo),
  );
  let { start, end } = windowFor(state.days, state.offset);
  // weekly: start on a Monday so the first bucket is a whole week
  if (state.gran === "week" && start) start = weekStart(start);
  const dates = LAST ? dateRange(start, end) : [];
  // previous period: the same days shifted back; by whole weeks when weekly so buckets line up
  const shift = state.gran === "week" ? Math.ceil(dates.length / 7) * 7 : dates.length;
  const prevDates = state.days ? dates.map((d) => addDays(d, -shift)) : [];
  return { repos, dates, prevDates };
}

// Days whose views stand far above the trailing 28-day median (median + 4·MAD).
function spikes(dates, values) {
  const out = [];
  values.forEach((v, i) => {
    if (v == null || v < 20) return;
    const win = values.slice(Math.max(0, i - 28), i).filter((x) => x != null);
    if (win.length < 7) return;
    const m = median(win);
    const mad = median(win.map((x) => Math.abs(x - m))) * 1.4826;
    if (v > m + 4 * Math.max(mad, 1) && v >= 2 * m) out.push({ i, date: dates[i], value: v, ratio: m ? v / m : null });
  });
  return out;
}

// ---------- line chart ----------
function niceScale(max) {
  if (max <= 0) return { max: 4, step: 1 };
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw);
  const s = Math.max(step, 1);
  return { max: Math.ceil(max / s) * s, step: s };
}

let chartSeq = 0;
/**
 * opts: labels, series[{name,color,values,ghost?,context?,dates?,dashed?}] (dashed? overrides the chart-wide dashed for that line), weekly,
 * dashed[bool] (bucket incomplete: partial day/week or not every repo collected),
 * notes[string] (tooltip note per bucket), uncovered[bool], marks[{i,kind,text}], csv, name
 */
const openTables = new Set(); // a re-render keeps each chart's Table as the user left it
function lineChart(host, opts) {
  const { labels, series, weekly, dashed = [], notes = [], uncovered = [], marks = [], csv, name = "Chart" } = opts;
  // the toggle event lands a task later, so also read the open state off the DOM being replaced
  if (host.querySelector("details.tableview")?.open) openTables.add(csv);
  host.replaceChildren();
  if (!labels.length || !series.some((s) => hasAny(s.values))) {
    const msg = uncovered.length && uncovered.every(Boolean) ? "Not collected yet for this range" : "No traffic in this range";
    host.append(el("div", { class: "empty" }, msg));
    return;
  }
  const id = ++chartSeq;
  const solid = series.filter((s) => !s.ghost && !s.context);
  const context = series.filter((s) => s.context);
  if (series.length >= 2) {
    const lg = el("div", { class: "legend" });
    if (context.length) {
      const item = el("span");
      const key = el("i", { class: "context" });
      key.style.background = context[0].color;
      item.append(key, document.createTextNode(`${context.length} more repos`));
      lg.append(item);
    }
    for (const s of series.filter((s) => !s.context)) {
      const item = el("span");
      const key = el("i", { class: s.ghost ? "ghost" : "" });
      key.style.background = s.color;
      item.append(key, document.createTextNode(s.name));
      lg.append(item);
    }
    host.append(lg);
  }
  const direct = solid.length >= 2 && solid.length <= 4;
  const W = Math.max(host.clientWidth, 280);
  const H = 230;
  const longest = direct ? maxOf(solid.map((s) => s.name.length), 0) : 0;
  const m = { l: 40, r: direct ? Math.min(14 + longest * 6.2, 130) : 14, t: 10, b: marks.some((k) => k.kind === "release") ? 34 : 24 };
  const pw = W - m.l - m.r;
  const ph = H - m.t - m.b;
  const n = labels.length;
  const maxV = maxOf(series.map((s) => maxOf(s.values, 0)), 0);
  // values below 0 (stars lost) extend the axis down; the step comes from the whole span, 0 stays the baseline
  const minV = series.reduce((a, s) => s.values.reduce((b, v) => (v != null && v < b ? v : b), a), 0);
  const sc = niceScale(maxV - minV);
  const lo = minV < 0 ? -Math.ceil(-minV / sc.step) * sc.step : 0;
  const hi = minV < 0 ? Math.ceil(maxV / sc.step) * sc.step : sc.max;
  const x = (i) => m.l + (n === 1 ? pw / 2 : (i * pw) / (n - 1));
  const y = (v) => m.t + ph - ((v - lo) / (hi - lo)) * ph;
  const half = n > 1 ? pw / (n - 1) / 2 : pw / 2;

  const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, height: H, role: "img" });
  svg.setAttribute("aria-label", solid.map((s) => s.name).join(", ") + " over time");
  const defs = sv("defs");
  const pat = sv("pattern", { id: `hatch${id}`, width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
  pat.append(sv("line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "hatch" }));
  defs.append(pat);
  svg.append(defs);

  // not-collected spans: hatched, so a gap never reads as zero
  for (let i = 0; i < n; i++) {
    if (!uncovered[i]) continue;
    let j = i;
    while (j + 1 < n && uncovered[j + 1]) j++;
    const x0 = Math.max(m.l, x(i) - half);
    const x1 = Math.min(W - m.r, x(j) + half);
    svg.append(sv("rect", { x: x0, y: m.t, width: Math.max(1, x1 - x0), height: ph, fill: `url(#hatch${id})` }));
    if (x1 - x0 > 70) {
      const t = sv("text", { x: (x0 + x1) / 2, y: m.t + 14, "text-anchor": "middle", class: "dlabel" });
      t.textContent = "not collected";
      svg.append(t);
    }
    i = j;
  }

  const axis = sv("g", { class: "axis" });
  for (let v = lo; v <= hi + 1e-9; v += sc.step) {
    const yy = y(v);
    axis.append(sv("line", { x1: m.l, x2: W - m.r, y1: yy, y2: yy, class: v === 0 ? "baseline" : "gridline" }));
    const t = sv("text", { x: m.l - 8, y: yy + 4, "text-anchor": "end" });
    t.textContent = fmtCompact.format(v);
    axis.append(t);
  }
  const ticks = Math.min(n, Math.max(2, Math.floor(pw / 90)));
  const seen = new Set();
  for (let k = 0; k < ticks; k++) {
    const i = ticks === 1 ? 0 : Math.round((k * (n - 1)) / (ticks - 1));
    if (seen.has(i)) continue;
    seen.add(i);
    const anchor = n === 1 ? "middle" : i === 0 ? "start" : i === n - 1 ? "end" : "middle";
    const t = sv("text", { x: x(i), y: H - 4, "text-anchor": anchor });
    t.textContent = fmtMD.format(toDate(labels[i]));
    axis.append(t);
  }
  svg.append(axis);

  const pathFor = (vals, from, to) => {
    let d = "";
    let pen = false;
    for (let i = from; i <= to; i++) {
      const v = vals[i];
      if (v == null) {
        pen = false;
        continue;
      }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };
  // context lines, then ghosts, then the highlighted series on top
  const layer = (s) => (s.context ? 0 : s.ghost ? 1 : 2);
  for (const s of [...series].sort((a, b) => layer(a) - layer(b))) {
    const base = { fill: "none", stroke: s.color, "stroke-linejoin": "round", "stroke-linecap": "round" };
    if (s.context) {
      svg.append(sv("path", { ...base, d: pathFor(s.values, 0, n - 1), "stroke-width": 1, class: "contextline" }));
      continue;
    }
    if (s.ghost) {
      svg.append(sv("path", { ...base, d: pathFor(s.values, 0, n - 1), "stroke-width": 1.5, "stroke-dasharray": "1 3.5", class: "ghostline" }));
      continue;
    }
    // a segment touching an incomplete bucket is dashed, so a partial value never reads as a drop
    let solidD = "";
    let dashD = "";
    let pen = false;
    for (let i = 1; i < n; i++) {
      const a = s.values[i - 1];
      const b = s.values[i];
      if (a == null || b == null) {
        pen = false;
        continue;
      }
      const seg = `${x(i).toFixed(1)},${y(b).toFixed(1)}`;
      const from = `M${x(i - 1).toFixed(1)},${y(a).toFixed(1)}`;
      const sd = s.dashed ?? dashed;
      if (sd[i] || sd[i - 1]) {
        dashD += `${from}L${seg}`;
        pen = false;
      } else {
        solidD += `${pen ? "" : from}L${seg}`;
        pen = true;
      }
    }
    svg.append(sv("path", { ...base, d: solidD, "stroke-width": 2 }));
    if (dashD) svg.append(sv("path", { ...base, d: dashD, "stroke-width": 2, "stroke-dasharray": "4 4" }));
    s.values.forEach((v, i) => {
      const lone = v != null && (i === 0 || s.values[i - 1] == null) && (i === n - 1 || s.values[i + 1] == null);
      if (lone) svg.append(sv("circle", { cx: x(i), cy: y(v), r: 3, fill: s.color }));
    });
  }

  // spike rings on the first series; release ticks under the baseline
  const surface = cssVar("--surface-1");
  for (const k of marks) {
    if (k.kind === "spike") {
      const v = solid[0]?.values[k.i];
      if (v != null) svg.append(sv("circle", { cx: x(k.i), cy: y(v), r: 4.5, fill: surface, stroke: solid[0].color, "stroke-width": 2 }));
    } else if (k.kind === "release") {
      const xx = x(k.i);
      const by = m.t + ph;
      svg.append(sv("path", { d: `M${xx},${by + 4} l4,6 h-8 z`, class: "relmark" }));
    }
  }

  if (direct) {
    const ends = solid
      .map((s) => {
        let i = s.values.length - 1;
        while (i >= 0 && s.values[i] == null) i--;
        return i < 0 ? null : { s, yy: y(s.values[i]) };
      })
      .filter(Boolean)
      .sort((a, b) => a.yy - b.yy);
    for (let k = 1; k < ends.length; k++) ends[k].yy = Math.max(ends[k].yy, ends[k - 1].yy + 13);
    const overflow = ends.length ? Math.max(0, ends.at(-1).yy - (m.t + ph)) : 0;
    for (const e of ends) {
      const t = sv("text", { x: W - m.r + 8, y: e.yy - overflow + 4, class: "dlabel" });
      t.textContent = e.s.name;
      svg.append(t);
    }
  }

  // hover layer: crosshair snaps to the nearest bucket, tooltip lists every series
  const hair = sv("line", { y1: m.t, y2: m.t + ph, class: "crosshair", visibility: "hidden" });
  const dots = series.map((s) => sv("circle", { r: s.context ? 2.5 : 4, fill: s.color, stroke: surface, "stroke-width": s.context ? 1 : 2, visibility: "hidden" }));
  // with many lines, the line nearest the pointer is picked out and named
  const pick = series.length > 3;
  const hl = sv("path", { fill: "none", stroke: cssVar("--text-primary"), "stroke-width": 2.5, "stroke-linejoin": "round", visibility: "hidden" });
  svg.append(hl, hair, ...dots);
  const hit = sv("rect", {
    x: m.l - half, y: 0, width: pw + 2 * half, height: H, fill: "transparent", tabindex: 0, "data-fk": `chart:${csv}`,
    role: "img", "aria-roledescription": "chart", "aria-label": `${name}: use left and right arrow keys to read values; full values are in the Table below`,
  });
  svg.append(hit);
  const tip = $("#tooltip");
  let focusIdx = n - 1;
  const show = (i, cx, cy, picking = true) => {
    const xx = x(i);
    let near = null;
    if (pick && picking) {
      const box = svg.getBoundingClientRect();
      const py = ((cy - box.top) / box.height) * H;
      let best = 14;
      for (const s of series) {
        const v = s.values[i];
        if (s.ghost || v == null) continue;
        const d = Math.abs(y(v) - py);
        if (d < best) [best, near] = [d, s];
      }
    }
    hl.setAttribute("visibility", near ? "visible" : "hidden");
    if (near) hl.setAttribute("d", pathFor(near.values, 0, n - 1));
    hair.setAttribute("x1", xx);
    hair.setAttribute("x2", xx);
    hair.setAttribute("visibility", "visible");
    series.forEach((s, k) => {
      const v = s.values[i];
      dots[k].setAttribute("visibility", v == null || (s.context && s !== near) ? "hidden" : "visible");
      if (v != null) {
        dots[k].setAttribute("cx", xx);
        dots[k].setAttribute("cy", y(v));
      }
    });
    tip.replaceChildren();
    const head = (weekly ? "Week of " : "") + fmtFull.format(toDate(labels[i]));
    tip.append(el("div", { class: "t-date" }, head));
    if (uncovered[i]) tip.append(el("div", { class: "t-note" }, "Not collected"));
    else if (notes[i]) tip.append(el("div", { class: "t-note" }, notes[i]));
    let rows = [...series].sort((a, b) => (b.values[i] ?? -1) - (a.values[i] ?? -1));
    let hidden = 0;
    if (rows.length > TOOLTIP_ROWS + 2) {
      // many series: the largest values at this point, the rest summarized
      const shown = rows.filter((s) => s.values[i]).slice(0, TOOLTIP_ROWS);
      hidden = rows.filter((s) => s.values[i] && !shown.includes(s)).length;
      rows = shown;
    }
    if (near) {
      if (hidden && near.values[i] && !rows.includes(near)) hidden--;
      rows = [near, ...rows.filter((s) => s !== near)];
    }
    for (const s of rows) {
      const row = el("div", { class: "row" + (s.ghost ? " ghost" : "") + (s === near ? " hl" : "") });
      const key = el("i");
      key.style.background = s.color;
      const label = s.dates?.[i] ? `${s.name} · ${fmtMD.format(toDate(s.dates[i]))}` : s.name;
      row.append(key, el("b", {}, s.values[i] == null ? "–" : fmt.format(s.values[i])), el("span", {}, label));
      tip.append(row);
    }
    if (hidden) tip.append(el("div", { class: "more" }, `+${hidden} more with traffic`));
    for (const k of marks.filter((k) => k.i === i)) tip.append(el("div", { class: "t-note" }, k.text));
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    let left = cx + 14;
    if (left + r.width > innerWidth - 8) left = cx - r.width - 14;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.min(innerHeight - r.height - 8, Math.max(8, cy - r.height / 2))}px`;
  };
  const hide = () => {
    hl.setAttribute("visibility", "hidden");
    hair.setAttribute("visibility", "hidden");
    dots.forEach((d) => d.setAttribute("visibility", "hidden"));
    tip.hidden = true;
  };
  const idxAt = (clientX) => {
    const box = svg.getBoundingClientRect();
    const px = ((clientX - box.left) / box.width) * W;
    return n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / pw) * (n - 1))));
  };
  hit.addEventListener("pointermove", (e) => show(idxAt(e.clientX), e.clientX, e.clientY));
  hit.addEventListener("pointerleave", hide);
  hit.addEventListener("blur", hide);
  const showFocus = () => {
    const box = svg.getBoundingClientRect();
    show(focusIdx, box.left + (x(focusIdx) / W) * box.width, box.top + box.height / 2, false);
    $("#sr-live").textContent = tip.innerText.replace(/\n+/g, ", ");
  };
  hit.addEventListener("focus", showFocus);
  hit.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") focusIdx = Math.max(0, focusIdx - 1);
    else if (e.key === "ArrowRight") focusIdx = Math.min(n - 1, focusIdx + 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
    showFocus();
  });
  host.append(svg);

  // table view + CSV: every plotted value without hovering
  const det = el("details", { class: "tableview" });
  det.open = openTables.has(csv);
  det.addEventListener("toggle", () => (det.open ? openTables.add(csv) : openTables.delete(csv)));
  const sum_ = el("summary", { "data-fk": `table:${csv}` }, "Table");
  det.append(sum_);
  const wrap = el("div", { class: "tablewrap" });
  const table = el("table");
  const head = el("tr");
  head.append(el("th", {}, weekly ? "Week of" : "Date"), ...series.map((s) => el("th", {}, s.name)));
  table.append(head);
  for (let i = n - 1; i >= 0; i--) {
    const tr = el("tr");
    tr.append(el("td", {}, labels[i]), ...series.map((s) => el("td", {}, s.values[i] == null ? "–" : fmt.format(s.values[i]))));
    table.append(tr);
  }
  wrap.append(table);
  const dl = el("button", { type: "button", class: "ghostbtn small", "data-fk": `csv:${csv}` }, "Download CSV");
  dl.addEventListener("click", () =>
    downloadCSV(`${csv || "chart"}.csv`, [
      [weekly ? "week" : "date", ...series.map((s) => s.name)],
      ...labels.map((d, i) => [d, ...series.map((s) => s.values[i] ?? "")]),
    ]),
  );
  det.append(dl, wrap);
  host.append(det);
}

// One small chart per repo, all on the same x range; nothing folded away.
function renderMultiples(per, B, labels, weekly, dashedFor) {
  const host = $("#multiples");
  host.replaceChildren();
  host.closest(".card").hidden = per.length < 2;
  if (per.length < 2) return;
  const rows = per
    .map((p) => ({ p, vals: B(p.views).values, dashed: dashedFor(p.views) }))
    .sort((a, b) => b.p.tot.views - a.p.tot.views || a.p.r.full_name.localeCompare(b.p.r.full_name));
  const sharedMax = maxOf(rows.map((r) => maxOf(r.vals, 1)), 1);
  $("#multiples-hint").textContent = `views · ${rows.length} repos · ${state.scale === "shared" ? "shared" : "own"} y-scale`;
  const W = 200;
  const H = 44;
  const n = labels.length;
  for (const { p, vals, dashed } of rows) {
    const max = state.scale === "shared" ? sharedMax : maxOf(vals, 1);
    const x = (i) => (n === 1 ? W / 2 : (i * W) / (n - 1));
    const y = (v) => H - 1 - (v / max) * (H - 3);
    const box = el("div", { class: "mini" + (p.tot.views ? "" : " zero") });
    const head = el("button", { type: "button", title: `Show only ${p.r.full_name}`, "data-fk": `mini:${p.r.full_name}` });
    const name = el("span", { class: "n" });
    if (!state.owner) name.append(el("span", { class: "own" }, p.r.owner + "/"));
    name.append(document.createTextNode(p.r.name));
    head.append(name, el("span", { class: "v" }, fmt.format(p.tot.views)));
    head.addEventListener("click", () => setFilter(p.r.owner, p.r.full_name));
    const readout = el("div", { class: "readout" });
    const setReadout = (i) => {
      readout.replaceChildren();
      if (i == null) {
        readout.append(
          el("span", {}, p.tot.collected ? `peak ${fmt.format(maxOf(vals, 0))}` : "not collected in range"),
          el("span", {}, `${fmt.format(p.tot.visitors)} visitor-days`),
        );
        return;
      }
      const v = vals[i];
      readout.append(el("span", {}, (weekly ? "wk " : "") + fmtMD.format(toDate(labels[i]))), el("span", {}, v == null ? "not collected" : `${fmt.format(v)} views`));
    };
    setReadout(null);
    const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", "aria-hidden": "true" });
    let line = "";
    let dash = "";
    let area = "";
    let runStart = null;
    vals.forEach((v, i) => {
      if (v == null) {
        if (runStart != null) area += `L${x(i - 1)},${H}L${x(runStart)},${H}Z`;
        runStart = null;
        return;
      }
      const pt = `${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      if (runStart != null && (dashed[i] || dashed[i - 1])) {
        dash += `M${x(i - 1).toFixed(1)},${y(vals[i - 1]).toFixed(1)}L${pt}`;
        line += `M${pt}`;
      } else line += (runStart == null ? "M" : "L") + pt;
      area += (runStart == null ? `M${x(i).toFixed(1)},${H}L` : "L") + pt;
      if (runStart == null) runStart = i;
    });
    if (runStart != null) area += `L${x(n - 1)},${H}L${x(runStart)},${H}Z`;
    svg.append(
      sv("path", { d: area, class: "area" }),
      sv("path", { d: line, class: "ln", "vector-effect": "non-scaling-stroke" }),
      sv("path", { d: dash, class: "ln", "stroke-dasharray": "3 3", "vector-effect": "non-scaling-stroke" }),
    );
    const cursor = sv("line", { y1: 0, y2: H, class: "crosshair", "vector-effect": "non-scaling-stroke", visibility: "hidden" });
    svg.append(cursor);
    svg.addEventListener("pointermove", (e) => {
      const r = svg.getBoundingClientRect();
      const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
      cursor.setAttribute("x1", x(i));
      cursor.setAttribute("x2", x(i));
      cursor.setAttribute("visibility", "visible");
      setReadout(i);
    });
    svg.addEventListener("pointerleave", () => {
      cursor.setAttribute("visibility", "hidden");
      setReadout(null);
    });
    // keyboard: arrows on the focused tile step through its values
    let ki = n - 1;
    head.addEventListener("keydown", (e) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      e.stopPropagation();
      ki = Math.max(0, Math.min(n - 1, ki + (e.key === "ArrowRight" ? 1 : -1)));
      cursor.setAttribute("x1", x(ki));
      cursor.setAttribute("x2", x(ki));
      cursor.setAttribute("visibility", "visible");
      setReadout(ki);
    });
    head.addEventListener("blur", () => {
      cursor.setAttribute("visibility", "hidden");
      setReadout(null);
    });
    box.append(head, svg, readout);
    host.append(box);
  }
}

function sparkline(values) {
  const W = 110;
  const H = 24;
  const svg = sv("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, "aria-hidden": "true" });
  const max = maxOf(values, 1);
  const n = values.length;
  let d = "";
  let pen = false;
  values.forEach((v, i) => {
    if (v == null) return void (pen = false);
    const xx = n === 1 ? W / 2 : (i * (W - 2)) / (n - 1) + 1;
    d += `${pen ? "L" : "M"}${xx.toFixed(1)},${(H - 2 - (v / max) * (H - 4)).toFixed(1)}`;
    pen = true;
  });
  svg.append(sv("path", { d, fill: "none", stroke: cssVar("--series-1"), "stroke-width": 1.5, "stroke-linejoin": "round" }));
  return svg;
}

function deltaEl(cur, prev, complete) {
  const span = el("span", { class: "delta" });
  const p = complete ? pctChange(cur, prev) : null;
  if (p == null) {
    span.textContent = "—";
    span.title = complete ? "No previous traffic to compare" : "No collected days to compare with the previous period";
    span.setAttribute("aria-label", "no comparison");
    span.classList.add("flat");
    return span;
  }
  const dir = p > 0.005 ? "up" : p < -0.005 ? "down" : "flat";
  const pct = fmtPct.format(dir === "flat" ? 0 : p).replace(/^[+-]/, "");
  span.textContent = (dir === "up" ? "▲ " : dir === "down" ? "▼ " : "") + pct;
  span.classList.add(dir);
  span.title = `Previous period: ${fmt.format(prev)}`;
  span.setAttribute("aria-label", dir === "flat" ? "unchanged from previous period" : `${dir} ${pct} from previous period`);
  return span;
}

// ---------- render ----------
// Re-rendering replaces the DOM; put keyboard focus back on the same control.
function render() {
  const fk = document.activeElement?.dataset?.fk;
  renderAll();
  if (fk) document.querySelector(`[data-fk="${window.CSS?.escape ? CSS.escape(fk) : fk}"]`)?.focus({ preventScroll: true });
}

function renderAll() {
  const { repos, dates, prevDates } = selection();
  const N = dates.length;
  const weekly = state.gran === "week";
  const c = (v) => cssVar(v);
  const partial = dates.at(-1) === LAST;
  $("#tooltip").hidden = true; // its chart is about to be replaced

  const per = repos.map((r) => {
    const s = {
      views: dailySeries(r, "views", "count", dates),
      visitors: dailySeries(r, "views", "uniques", dates),
      clones: dailySeries(r, "clones", "count", dates),
      cloners: dailySeries(r, "clones", "uniques", dates),
      stars: starSeries(r, dates),
      pviews: dailySeries(r, "views", "count", prevDates),
      pvisitors: dailySeries(r, "views", "uniques", prevDates),
      pclones: dailySeries(r, "clones", "count", prevDates),
    };
    const firstIdx = s.stars.findIndex((v) => v != null);
    const lastStar = s.stars.findLast((v) => v != null) ?? null;
    s.tot = {
      views: sum(s.views), visitors: sum(s.visitors), clones: sum(s.clones), cloners: sum(s.cloners),
      pviews: sum(s.pviews), pvisitors: sum(s.pvisitors), pclones: sum(s.pclones),
      collected: hasAny(s.views),
      stars: lastStar, dstars: firstIdx >= 0 ? lastStar - s.stars[firstIdx] : null,
      starsFrom: firstIdx >= 0 ? dates[firstIdx] : null,
    };
    // deltas compare day j with day j - days, only where both were collected; the partial last day is left out
    const paired = (cur, prev) => {
      let c = 0, q = 0, k = 0;
      cur.forEach((v, j) => {
        if (v == null || prev[j] == null || (partial && j === N - 1)) return;
        c += v; q += prev[j]; k++;
      });
      return k ? [c, q] : null;
    };
    s.cmp = { views: paired(s.views, s.pviews), visitors: paired(s.visitors, s.pvisitors), clones: paired(s.clones, s.pclones) };
    s.tot.dviews = s.cmp.views ? pctChange(...s.cmp.views) : null;
    s.r = r;
    return s;
  });

  const agg = (k, n = N) => sumSeries(per.map((p) => p[k]), n);
  const total = (k) => sum(per.map((p) => p.tot[k]));
  // how many of the selected repos were collected on each day
  const covCount = (k) => (k === "p" ? prevDates : dates).map((_, i) => per.filter((p) => p[k === "p" ? "pviews" : "views"][i] != null).length);
  const cov = covCount("c");
  const pcov = covCount("p");
  const M = per.length;
  const uncovered = cov.map((n) => n === 0);
  // a day is incomplete if it is still being counted or only some repos were collected
  const dayIncomplete = cov.map((n, i) => (n > 0 && n < M) || (partial && i === N - 1));
  // deltas pair day j with day j-shift, only where both were collected (see p.cmp)
  const cmpTotal = (k) => {
    const xs = per.map((p) => p.cmp[k]).filter(Boolean);
    return xs.length ? [sum(xs.map((x) => x[0])), sum(xs.map((x) => x[1]))] : null;
  };
  const cmpDelta = (k) => { const v = cmpTotal(k); return deltaEl(v?.[0], v?.[1], !!v); };

  renderPeriod(dates);
  renderDetail(repos, per);

  // tiles
  const tiles = $("#tiles");
  tiles.replaceChildren();
  const roll = repos.map((r) => r.rollup).filter(Boolean);
  const withStars = per.filter((p) => p.tot.stars != null);
  const ds = sum(withStars.map((p) => p.tot.dstars));
  const starsFrom = withStars.map((p) => p.tot.starsFrom).sort()[withStars.length - 1];
  const starSub = !withStars.length
    ? "no snapshot in range"
    : `${ds >= 0 ? "+" : ""}${fmt.format(ds)} ${starsFrom > dates[0] ? `since ${fmtMD.format(toDate(starsFrom))}` : "in range"}`;
  const tileDefs = [
    ["Views", total("views"), cmpDelta("views")],
    ["Visitor-days", total("visitors"), cmpDelta("visitors"), "daily unique visitors, summed"],
    state.offset
      ? ["Unique visitors", null, null, "only known for the latest 14 days"]
      : ["Unique visitors", roll.length ? sum(roll.map((r) => r.views.uniques)) : null, null, "GitHub's last 14 days" + (repos.length > 1 ? ", per repo summed" : "")],
    ["Clones", total("clones"), cmpDelta("clones"), `${fmt.format(total("cloners"))} cloner-days`],
    ["Stars", withStars.length ? sum(withStars.map((p) => p.tot.stars)) : null, null, starSub],
  ];
  for (const [label, value, delta, sub] of tileDefs) {
    const t = el("div", { class: "tile" });
    const top = el("div", { class: "label" }, label);
    const val = el("div", { class: "value" }, value == null ? "–" : fmt.format(value));
    if (delta && state.days) val.append(delta);
    t.append(top, val);
    if (sub) t.append(el("div", { class: "sub" }, sub));
    tiles.append(t);
  }

  // daily spikes, mapped onto display buckets
  const views = agg("views");
  const B = (vals, how) => bucket(dates, vals, how);
  const vb = B(views);
  const toBucket = (dayIdx) => vb.groups.findIndex((g) => g.includes(dayIdx));
  // spikes only on days every selected repo was collected: a repo joining is not a spike
  const spk = spikes(dates, views.map((v, i) => (cov[i] === M && !(partial && i === N - 1) ? v : null)));
  const spikeMarks = spk.map((s) => ({
    i: toBucket(s.i), kind: "spike",
    text: `Spike: ${fmt.format(s.value)} views on ${fmtMD.format(toDate(s.date))}` + (s.ratio ? ` (${s.ratio.toFixed(1)}× typical)` : ""),
  }));
  const relMarks = state.repo
    ? repos.flatMap((r) => r.releases.filter((x) => x.date >= dates[0] && x.date <= dates.at(-1)).map((x) => ({
        i: toBucket(dates.indexOf(x.date)), kind: "release", text: `Release ${x.tag}`,
      })))
    : [];
  const ub = vb.groups.map((g) => g.every((i) => uncovered[i]));
  const dashed = vb.groups.map((g, b) => !ub[b] && ((weekly && g.length < 7) || g.some((i) => dayIncomplete[i] || uncovered[i])));
  // one repo's own line: dashed where its bucket is partial or it missed a day
  const dashedFor = (vals) =>
    vb.groups.map((g) => g.some((i) => vals[i] != null) && ((weekly && g.length < 7) || g.some((i) => vals[i] == null) || (partial && g.includes(N - 1))));
  const notes = vb.groups.map((g) => {
    const out = [];
    if (weekly && g.length < 7) out.push(`${g.length} of 7 days`);
    if (partial && g.includes(N - 1)) out.push("today is still being counted");
    const least = Math.min(...g.map((i) => cov[i]));
    if (least < M) out.push(`only ${least} of ${M} repos collected`);
    return out.join(" · ");
  });

  const prevB = (k) => {
    if (!state.compare || !prevDates.length) return null;
    // prevDates[j] lines up with dates[j]: group the previous days exactly like the current ones,
    // dropping days when not every selected repo was collected (so joins don't read as growth)
    const daily = agg(k, prevDates.length).map((v, j) => (pcov[j] === M ? v : null));
    return {
      values: vb.groups.map((g) => (hasAny(g.map((i) => daily[i])) ? sum(g.map((i) => daily[i])) : null)),
      dates: vb.groups.map((g) => prevDates[g[0]]),
    };
  };
  const plot = (id) => document.querySelector(`#${id} .plot`);
  const ghost = c("--series-other");

  const pv = prevB("pviews");
  lineChart(plot("chart-views"), {
    labels: vb.labels, weekly, dashed, notes, uncovered: ub, marks: [...spikeMarks, ...relMarks], csv: "views", name: "Views",
    series: pv
      ? [{ name: "Views", color: c(PALETTE[0]), values: vb.values }, { name: "Previous period", color: ghost, ghost: true, ...pv }]
      : [
          { name: "Views", color: c(PALETTE[0]), values: vb.values },
          { name: "Visitor-days", color: c(PALETTE[1]), values: B(agg("visitors")).values },
        ],
  });

  const cb = B(agg("clones"));
  const pc = prevB("pclones");
  lineChart(plot("chart-clones"), {
    labels: cb.labels, weekly, dashed, notes, uncovered: ub, marks: relMarks, csv: "clones", name: "Clones",
    series: pc
      ? [{ name: "Clones", color: c(PALETTE[0]), values: cb.values }, { name: "Previous period", color: ghost, ghost: true, ...pc }]
      : [
          { name: "Clones", color: c(PALETTE[0]), values: cb.values },
          { name: "Cloner-days", color: c(PALETTE[1]), values: B(agg("cloners")).values },
        ],
  });

  // views by repo: the top repos in color, every other repo as its own thin
  // gray line (never summed into an "Other" that hides who moved).
  // The colored set and each repo's color come from all-time views in scope, so
  // changing the range or period never repaints a line.
  const label = (p) => (state.owner ? p.r.name : p.r.full_name);
  const rank = (p) => COLOR_RANK.get(p.r.full_name) ?? Infinity;
  const byRank = [...per].sort((a, b) => rank(a) - rank(b));
  const top = byRank.filter((p) => rank(p) < TOP_REPOS);
  const byRepo = [
    ...byRank.filter((p) => rank(p) >= TOP_REPOS && p.tot.views > 0).map((p) => ({ name: label(p), color: ghost, context: true, values: B(p.views).values })),
    ...top.map((p) => ({ name: label(p), color: c(colorOf(p.r)), values: B(p.views).values, dashed: dashedFor(p.views) })),
  ];
  $("#chart-byrepo").hidden = !!state.repo;
  if (!state.repo)
    lineChart(plot("chart-byrepo"), { labels: vb.labels, weekly, dashed, notes, uncovered: ub, series: byRepo, csv: "views-by-repo", name: "Views by repo" });

  // One repo: its star count. Several: stars gained since each repo's first snapshot
  // in range, so a repo whose snapshots start mid-range adds 0, not a jump.
  const gained = M > 1;
  const starVals = gained
    ? sumSeries(per.map((p) => {
        const base = p.stars.find((v) => v != null);
        return p.stars.map((v) => (v == null ? null : v - base));
      }), N)
    : agg("stars");
  const st = B(starVals, "last");
  const starName = gained ? "Stars gained" : "Stars";
  $("#chart-stars figcaption").textContent = gained ? "Stars gained in range" : "Stars";
  lineChart(plot("chart-stars"), {
    labels: st.labels, weekly, marks: relMarks, csv: "stars", name: starName,
    uncovered: st.values.map((v) => v == null),
    series: [{ name: starName, color: c(PALETTE[0]), values: st.values }],
  });

  renderPages(repos, dates, B, weekly);
  renderMultiples(per, B, vb.labels, weekly, dashedFor);
  renderInsights(per, spk, repos, dates);
  renderTable(per, B);
  // "since" only means something for entries that appeared after collection began
  const firstSeen = (r, x) => (x.first_seen > r.first_fetch ? x.first_seen : null);
  renderBars($("#referrers"), repos.flatMap((r) => r.referrers.map((x) => ({ ...x, first_seen: firstSeen(r, x), key: x.referrer, label: x.referrer }))));
  renderBars(
    $("#paths"),
    repos.flatMap((r) =>
      r.paths.map((x) => ({ ...x, first_seen: firstSeen(r, x), key: x.path, label: x.path.replace(/^\/[^/]+\/[^/]+/, r.full_name), repo: r.full_name })),
    ),
  );
  $("#clear").hidden = !(state.owner || state.repo || state.offset);
}

// Visits of the repos' github.io sites, counted by GoatCounter. GitHub's own numbers above
// are views of the repo on github.com and never include these.
function renderPages(repos, dates, B, weekly) {
  const P = DATA.pages;
  const box = $("#pages");
  // hidden without GoatCounter data, and for a selection that has no site with visits
  const mine = P?.since ? repos.filter((r) => P.sites[r.full_name]) : [];
  box.hidden = !mine.length;
  if (box.hidden) return;
  const on = (d) => d >= P.since && d <= P.updated;
  const rows = mine
    .map((r) => {
      const values = dates.map((d) => (on(d) ? P.sites[r.full_name][d] ?? 0 : null));
      return { r, values, total: sum(values) };
    })
    .sort((a, b) => b.total - a.total || a.r.full_name.localeCompare(b.r.full_name));
  const pb = B(sumSeries(rows.map((x) => x.values), dates.length));
  lineChart($("#chart-pages .plot"), {
    labels: pb.labels, weekly, csv: "pages-visits", name: "GitHub Pages visits",
    uncovered: pb.groups.map((g) => g.every((i) => !on(dates[i]))),
    // the day of the last collection is still being counted
    dashed: pb.groups.map((g) => g.some((i) => on(dates[i])) && ((weekly && g.length < 7) || g.some((i) => !on(dates[i]) || dates[i] === P.updated))),
    series: [{ name: "Visits", color: cssVar(PALETTE[0]), values: pb.values }],
  });
  $("#pages-hint").textContent = `counted since ${fmtMDY.format(toDate(P.since))}`;
  const host = $("#pages-sites");
  host.replaceChildren();
  const max = Math.max(rows[0].total, 1);
  for (const { r, total } of rows) {
    const root = r.name.toLowerCase() === `${r.owner.toLowerCase()}.github.io`;
    const site = `${r.owner.toLowerCase()}.github.io/${root ? "" : r.name}`;
    const row = el("button", { class: "bar", type: "button", title: `Show only ${r.full_name}`, "data-fk": `pages:${r.full_name}` });
    const fill = el("span", { class: "fill" });
    fill.style.width = `${(total / max) * 100}%`;
    row.append(fill, el("span", { class: "name" }, site), el("span", { class: "num" }, fmt.format(total)));
    row.addEventListener("click", () => setFilter(r.owner, r.full_name));
    host.append(row);
  }
}

// Stable color per repo: rank by all-time views across the whole dataset.
let COLOR_RANK = new Map();
function colorOf(repo) {
  const k = COLOR_RANK.get(repo.full_name);
  return k != null && k < PALETTE.length ? PALETTE[k] : "--series-other";
}
function rankColors() {
  const scope = DATA.repos.filter((r) => (!state.owner || r.owner === state.owner) && (!state.repo || r.full_name === state.repo));
  const tot = (r) => Object.values(r.views || {}).reduce((a, v) => a + v.count, 0);
  COLOR_RANK = new Map([...scope].sort((a, b) => tot(b) - tot(a) || a.full_name.localeCompare(b.full_name)).map((r, i) => [r.full_name, i]));
}

function renderPeriod(dates) {
  const sameYear = dates.length && dates[0].slice(0, 4) === dates.at(-1).slice(0, 4);
  const label = dates.length ? `${(sameYear ? fmtMD : fmtMDY).format(toDate(dates[0]))} – ${fmtMDY.format(toDate(dates.at(-1)))}` : "–";
  $("#period-label").textContent = label;
  const { start } = windowFor(state.days, state.offset + 1);
  const prevOff = !state.days || addDays(start, state.days - 1) < FIRST;
  const nextOff = !state.days || state.offset === 0;
  const had = document.activeElement;
  $("#prev").disabled = prevOff;
  $("#next").disabled = nextOff;
  // a button that just got disabled drops focus; hand it to the other one, else the label
  if ((had === $("#prev") && prevOff) || (had === $("#next") && nextOff)) {
    const other = had === $("#prev") ? $("#next") : $("#prev");
    (other.disabled ? $("#period-label") : other).focus();
  }
}

function renderDetail(repos, per) {
  const box = $("#detail");
  box.replaceChildren();
  box.hidden = !state.repo || repos.length !== 1;
  if (box.hidden) return;
  const r = repos[0];
  const life = (k) => Object.values(r[k] || {}).reduce((a, v) => a + v.count, 0);
  const h = el("div", { class: "cardhead" });
  const title = el("h2");
  const a = el("a", { href: r.html_url, target: "_blank", rel: "noopener" }, r.full_name);
  title.append(a);
  if (r.private) title.append(el("span", { class: "badge" }, "private"));
  h.append(title);
  box.append(h);
  if (r.description) box.append(el("p", { class: "desc" }, r.description));
  const facts = el("dl", { class: "facts" });
  const add = (k, v) => facts.append(el("dt", {}, k), el("dd", {}, v));
  if (r.rollup) {
    add("Last 14 days (GitHub)", `${fmt.format(r.rollup.views.count)} views · ${fmt.format(r.rollup.views.uniques)} unique visitors · ${fmt.format(r.rollup.clones.count)} clones · ${fmt.format(r.rollup.clones.uniques)} unique cloners`);
  }
  add("Collected so far", `${fmt.format(life("views"))} views · ${fmt.format(life("clones"))} clones since ${fmtMDY.format(toDate(r.covered[0]?.[0] || r.since))}`);
  const lastRel = r.releases.at(-1);
  if (lastRel) add("Latest release", `${lastRel.tag} · ${fmtMDY.format(toDate(lastRel.date))}`);
  if (r.language) add("Language", r.language);
  box.append(facts);
}

function renderInsights(per, spk, repos, dates) {
  const ul = $("#insights");
  ul.replaceChildren();
  const items = [];
  const big = [...spk].sort((a, b) => b.value - a.value)[0];
  if (big)
    items.push(`Biggest spike: ${fmt.format(big.value)} views on ${fmtMD.format(toDate(big.date))}` + (big.ratio ? `, ${big.ratio.toFixed(1)}× a typical day` : ""));
  const growers = per.filter((p) => p.tot.dviews != null && p.tot.views >= 50).sort((a, b) => b.tot.dviews - a.tot.dviews);
  if (growers.length > 1 && growers[0].tot.dviews > 0.1)
    items.push(`Fastest growing: ${growers[0].r.full_name} (${fmtPct.format(growers[0].tot.dviews)} views vs previous period)`);
  // a referrer that first showed up after a repo's first collection is genuinely new
  const fresh = repos
    .flatMap((r) => r.referrers.map((x) => ({ ...x, repo: r.full_name, firstFetch: r.first_fetch })))
    .filter((x) => dates.length && x.first_seen >= dates[0] && x.first_seen <= dates.at(-1) && x.first_seen > (x.firstFetch || ""))
    .sort((a, b) => b.count - a.count)[0];
  if (fresh) items.push(`New referrer: ${fresh.referrer} → ${fresh.repo}, first seen ${fmtMD.format(toDate(fresh.first_seen))}`);
  for (const t of items) ul.append(el("li", {}, t));
  ul.hidden = !items.length;
}

const COLS = [
  ["name", "Repository"],
  ["trend", "Views trend"],
  ["views", "Views"],
  ["dviews", "Δ"],
  ["visitors", "Visitor-days"],
  ["clones", "Clones"],
  ["stars", "Stars"],
  ["dstars", "Δ Stars"],
];

function renderTable(per, B) {
  const table = $("#repos");
  table.replaceChildren();
  const head = el("tr");
  for (const [key, label] of COLS) {
    const th = el("th", { scope: "col" });
    if (key === "trend") th.textContent = label;
    else {
      const b = el("button", { type: "button", class: "sort", "data-key": key, "data-fk": `sort:${key}` }, label);
      if (key === "dviews") b.title = "Views vs the previous period of the same length";
      if (key === state.sortKey) {
        th.setAttribute("aria-sort", state.sortDir < 0 ? "descending" : "ascending");
        b.append(el("span", { "aria-hidden": "true" }, state.sortDir < 0 ? " ↓" : " ↑"));
      }
      th.append(b);
    }
    head.append(th);
  }
  table.append(head);
  const sortBy = (key) => {
    state.sortDir = state.sortKey === key ? -state.sortDir : key === "name" ? 1 : -1;
    state.sortKey = key;
    render();
  };
  head.addEventListener("click", (e) => {
    const key = e.target.closest("button.sort")?.dataset.key;
    if (key) sortBy(key);
  });
  // rows without a value (no comparison, no stars) always sink to the bottom
  const val = (p, k) => (k === "dviews" ? p.tot.dviews : p.tot[k]);
  const rows = [...per].sort((a, b) => {
    if (state.sortKey === "name") return state.sortDir * a.r.full_name.localeCompare(b.r.full_name);
    const va = val(a, state.sortKey);
    const vb = val(b, state.sortKey);
    if (va == null || vb == null) return (va == null) - (vb == null) || a.r.full_name.localeCompare(b.r.full_name);
    return state.sortDir * (va - vb) || a.r.full_name.localeCompare(b.r.full_name);
  });
  for (const p of rows) {
    const tr = el("tr");
    const name = el("td", { class: "name" });
    const btn = el("button", { type: "button", title: "Show only this repo", "data-fk": `row:${p.r.full_name}` });
    btn.append(el("span", { class: "own" }, p.r.owner + "/"), document.createTextNode(p.r.name));
    btn.addEventListener("click", () => setFilter(p.r.owner, p.r.full_name));
    name.append(btn);
    if (p.r.private) name.append(el("span", { class: "badge" }, "private"));
    const spark = el("td", { class: "spark" });
    spark.append(sparkline(B(p.views).values));
    const num = (v) => (v == null || !p.tot.collected ? "–" : fmt.format(v));
    tr.append(name, spark, el("td", {}, num(p.tot.views)));
    const d = el("td");
    if (state.days) d.append(deltaEl(p.cmp.views?.[0], p.cmp.views?.[1], !!p.cmp.views));
    else d.textContent = "";
    tr.append(d);
    for (const k of ["visitors", "clones"]) tr.append(el("td", {}, num(p.tot[k])));
    tr.append(el("td", {}, p.tot.stars == null ? "–" : fmt.format(p.tot.stars)));
    tr.append(el("td", {}, p.tot.dstars == null ? "–" : (p.tot.dstars > 0 ? "+" : "") + fmt.format(p.tot.dstars)));
    table.append(tr);
  }
  $("#repos-csv").onclick = () =>
    downloadCSV("repos.csv", [
      ["repo", "views", "views_prev", "visitor_days", "clones", "cloner_days", "stars", "stars_delta"],
      ...rows.map((p) => [p.r.full_name, p.tot.views, p.tot.pviews, p.tot.visitors, p.tot.clones, p.tot.cloners, p.tot.stars, p.tot.dstars]),
    ]);
}

function renderBars(host, items) {
  host.replaceChildren();
  const merged = new Map();
  for (const it of items) {
    const k = it.key + "\0" + it.label;
    const cur = merged.get(k) || { ...it, count: 0, uniques: 0, peak: 0 };
    cur.count += it.count;
    cur.uniques += it.uniques;
    cur.peak = Math.max(cur.peak, it.peak || 0);
    // merged across repos: "new" only if it is new everywhere it appears
    cur.first_seen = cur.count === it.count ? it.first_seen : cur.first_seen && it.first_seen ? (it.first_seen < cur.first_seen ? it.first_seen : cur.first_seen) : null;
    merged.set(k, cur);
  }
  const all = [...merged.values()].sort((a, b) => b.count - a.count);
  const LIMIT = 25;
  const list = host.dataset.all === "1" ? all : all.slice(0, LIMIT);
  if (!list.length) return void host.append(el("div", { class: "none" }, "Nothing in the last 14 days"));
  const max = list[0].count;
  for (const it of list) {
    const row = it.repo ? el("button", { class: "bar", type: "button" }) : el("div", { class: "bar" });
    const fill = el("span", { class: "fill" });
    fill.style.width = `${(it.count / max) * 100}%`;
    const name = el("span", { class: "name" }, it.label);
    const meta = [];
    if (it.first_seen) meta.push(`new since ${fmtMD.format(toDate(it.first_seen))}`);
    if (it.peak > it.count) meta.push(`peak ${fmt.format(it.peak)}`);
    const sub = el("span", { class: "sub" }, meta.join(" · "));
    row.append(fill, name, sub, el("span", { class: "num" }, fmt.format(it.count)), el("span", { class: "num muted" }, fmt.format(it.uniques)));
    row.title = `${it.label}: ${fmt.format(it.count)} views, ${fmt.format(it.uniques)} unique` + (it.peak ? ` (best 14-day window: ${fmt.format(it.peak)})` : "");
    if (it.repo) row.addEventListener("click", () => setFilter(it.repo.split("/")[0], it.repo));
    host.append(row);
  }
  if (all.length > LIMIT) {
    const more = el("button", { type: "button", class: "ghostbtn small more", "data-fk": `more:${host.id}` },
      host.dataset.all === "1" ? "Show top 25" : `Show all ${fmt.format(all.length)}`);
    more.addEventListener("click", () => {
      host.dataset.all = host.dataset.all === "1" ? "" : "1";
      render();
    });
    host.append(more);
  }
}

// ---------- controls & URL state ----------
function setFilter(owner, repo) {
  state.owner = owner;
  state.repo = repo;
  syncControls();
  update();
  scrollTo({ top: 0, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

function syncControls() {
  for (const b of document.querySelectorAll("#range button")) b.setAttribute("aria-pressed", String(+b.dataset.days === state.days));
  for (const b of document.querySelectorAll("#gran button")) b.setAttribute("aria-pressed", String(b.dataset.gran === state.gran));
  for (const b of document.querySelectorAll("#scale button")) b.setAttribute("aria-pressed", String(b.dataset.scale === state.scale));
  $("#owner").value = state.owner;
  $("#compare").checked = state.compare;
  $("#compare").disabled = !state.days;
  const repoSel = $("#repo");
  repoSel.replaceChildren(el("option", { value: "" }, "All"));
  for (const r of DATA.repos.filter((r) => !state.owner || r.owner === state.owner))
    repoSel.append(el("option", { value: r.full_name }, state.owner ? r.name : r.full_name));
  repoSel.value = state.repo;
}

function update() {
  const p = new URLSearchParams();
  for (const k of ["days", "offset", "owner", "repo", "gran", "compare", "scale"])
    if (state[k] !== DEFAULTS[k]) p.set(k, state[k] === true ? "1" : state[k]);
  const qs = p.toString();
  history.replaceState(null, "", qs ? "#" + qs : location.pathname + location.search);
  rankColors();
  render();
}

function readHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  Object.assign(state, DEFAULTS);
  if (p.has("days")) state.days = RANGES.includes(Number(p.get("days"))) ? Number(p.get("days")) : DEFAULTS.days;
  const maxOffset = state.days && FIRST ? Math.floor((Date.parse(LAST) - Date.parse(FIRST)) / DAY_MS / state.days) : 0;
  state.offset = Math.min(maxOffset, Math.max(0, Math.trunc(Number(p.get("offset")) || 0)));
  state.owner = p.get("owner") || "";
  state.repo = p.get("repo") || "";
  state.gran = p.get("gran") === "week" ? "week" : "day";
  state.compare = p.get("compare") === "1";
  state.scale = p.get("scale") === "shared" ? "shared" : "own";
  if (state.owner && !DATA.repos.some((r) => r.owner === state.owner)) state.owner = "";
  if (state.repo && !DATA.repos.some((r) => r.full_name === state.repo && (!state.owner || r.owner === state.owner))) state.repo = "";
  if (state.repo && !state.owner) state.owner = state.repo.split("/")[0];
}

function setRange(days) {
  state.days = days;
  state.offset = 0;
  if (days > 120 || days === 0) state.gran = "week";
  else if (days <= 30) state.gran = "day";
  syncControls();
  update();
}
function shift(dir) {
  if (!state.days) return;
  const btn = dir > 0 ? $("#prev") : $("#next");
  if (btn.disabled) return;
  state.offset = Math.max(0, state.offset + dir);
  update();
}

function renderChrome() {
  const v = DATA.status?.viewer;
  if (v?.login) {
    $("#who").textContent = v.name ? `${v.name} (@${v.login})` : `@${v.login}`;
    if (v.html_url?.startsWith("https://github.com/")) $("#brand").setAttribute("href", v.html_url);
    if (v.avatar) {
      const img = $("#avatar");
      img.src = v.avatar;
      img.alt = v.login;
      img.classList.add("avatar");
    }
  }
  const owners = [...new Set(DATA.repos.map((r) => r.owner))].sort((a, b) => a.localeCompare(b));
  for (const o of owners) $("#owner").append(el("option", { value: o }, o));
  $("#meta").textContent =
    `${DATA.repos.length} repos · ${owners.join(", ")} · tracking since ${FIRST ? fmtMDY.format(toDate(FIRST)) : "–"}` +
    ` · data through ${LAST ? fmtMDY.format(toDate(LAST)) : "–"} UTC` +
    (DATA.status?.collected ? ` · last collected ${fmtMDY.format(toDate(DATA.status.collected))}` : "");

  const st = DATA.status;
  if (st?.errors?.length) {
    const box = $("#status");
    const det = el("details");
    const no403 = st.errors.filter((e) => e.status === 403).length;
    det.append(el("summary", {}, `${st.errors.length} repo(s) failed in the last collection (${st.collected})` + (no403 ? ` · ${no403} without push access` : "")));
    const ul = el("ul");
    for (const e of st.errors) ul.append(el("li", {}, `${e.repo}: ${e.status ?? "error"} ${e.status === 403 ? "(traffic needs push access)" : e.message}`));
    det.append(ul);
    box.append(det);
    box.hidden = false;
  }

  const foot = $("#foot");
  const a = el("a", { href: "data.json" }, "data.json");
  foot.append(document.createTextNode("Raw data: "), a);
  foot.append(document.createTextNode(" · Badges: badges/<owner>/<repo>/views.json for shields.io endpoint · Traffic days are UTC; the last day is partial (dashed)."));
}

function bindKeys() {
  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || $("#help").open) return;
    const k = e.key.toLowerCase();
    // Esc and ? always work; single-character shortcuts can be turned off (WCAG 2.1.4)
    if (k !== "escape" && k !== "?" && pref.get("shortcuts") === "off") return;
    if (e.target.closest?.("input:not([type=checkbox]),select,textarea,[contenteditable]")) return;
    // arrows belong to whatever control has focus; they page periods only from the page itself
    if ((k === "arrowleft" || k === "arrowright") && e.target !== document.body) return;
    const ranges = { 1: 14, 2: 30, 3: 90, 4: 365, a: 0 };
    if (k in ranges) setRange(ranges[k]);
    else if (k === "arrowleft") shift(1);
    else if (k === "arrowright") shift(-1);
    else if (k === "x" && state.days) {
      state.compare = !state.compare;
      syncControls();
      update();
    } else if (k === "w") {
      state.gran = state.gran === "day" ? "week" : "day";
      syncControls();
      update();
    } else if (k === "/") $("#repo").focus();
    else if (k === "escape") clearFilters();
    else if (k === "?") $("#help").showModal();
    else return;
    e.preventDefault();
  });
}
function clearFilters() {
  state.owner = "";
  state.repo = "";
  state.offset = 0;
  syncControls();
  update();
}

async function main() {
  const res = await fetch("data.json", { cache: "no-cache" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  DATA = await res.json();
  LAST = DATA.repos.reduce((m, r) => (r.updated > m ? r.updated : m), "");
  FIRST = DATA.repos.reduce((m, r) => {
    const s = r.covered[0]?.[0];
    return s && (!m || s < m) ? s : m;
  }, "");
  renderChrome();
  if (!DATA.repos.length) {
    $("#main").replaceChildren(el("p", { class: "card empty" }, "No data yet. The first collection run fills this in."));
    return;
  }
  readHash();
  syncControls();
  $("#main").classList.remove("loading");
  $("#main").removeAttribute("aria-busy");

  $("#range").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (b) setRange(Number(b.dataset.days));
  });
  $("#gran").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.gran = b.dataset.gran;
    syncControls();
    update();
  });
  $("#owner").addEventListener("change", (e) => {
    state.owner = e.target.value;
    state.repo = "";
    syncControls();
    update();
  });
  $("#repo").addEventListener("change", (e) => {
    state.repo = e.target.value;
    if (state.repo) state.owner = state.repo.split("/")[0];
    syncControls();
    update();
  });
  $("#compare").addEventListener("change", (e) => {
    state.compare = e.target.checked;
    update();
  });
  $("#scale").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state.scale = b.dataset.scale;
    syncControls();
    update();
  });
  $("#prev").addEventListener("click", () => shift(1));
  $("#next").addEventListener("click", () => shift(-1));
  $("#clear").addEventListener("click", clearFilters);
  $("#help-open").addEventListener("click", () => $("#help").showModal());
  const sc = $("#shortcuts-on");
  sc.checked = pref.get("shortcuts") !== "off";
  sc.addEventListener("change", () => pref.set("shortcuts", sc.checked ? "on" : "off"));
  addEventListener("hashchange", () => {
    readHash();
    syncControls();
    rankColors();
    render();
  });
  bindKeys();
  let t;
  addEventListener("resize", () => {
    clearTimeout(t);
    t = setTimeout(render, 120);
  });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);
  update();
}

main().catch((e) => {
  $("#main").replaceChildren(el("p", { class: "card" }, `Failed to load data.json: ${e.message}`));
});
