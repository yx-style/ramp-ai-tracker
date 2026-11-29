"use strict";
const groups = [
  "现货／可中断",
  "按需挂牌",
  "按需成交指数",
  "一年期预留指数",
  "合约／期限价",
  "周度均价",
  "周度中位数",
  "按需调研",
  "现货与合约综合指数",
  "标准化租价指数",
  "其他报价",
];
const colors = [
  "#ab2a25",
  "#30343c",
  "#466e99",
  "#8d6515",
  "#91487e",
  "#27788e",
  "#514d86",
  "#854530",
];
const num = (n) => n.toLocaleString("en-US", { maximumFractionDigits: 8 }),
  dayMs = 86400000,
  toTime = (d) => Date.parse(d + "T00:00:00Z"),
  iso = (t) => new Date(t).toISOString().slice(0, 10);
const units = {
  "USD/GPU·h": "美元／GPU·小时",
  "CNY/GPU·h": "人民币元／GPU·小时",
  "百万 USD/MW·年": "百万美元／MW·年",
};
const unitName = (u) => units[u] || u;
let months = 0;
const panels = [],
  catalogCache = new Map(),
  bodyCache = new WeakMap();
function el(name, cls, text) {
  const e = document.createElement(name);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function svgEl(tag, attr, text) {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attr)) e.setAttribute(k, v);
  if (text !== undefined) e.textContent = text;
  return e;
}
function selector(label, options) {
  const s = el("select");
  s.setAttribute("aria-label", label);
  for (const [v, n] of options) s.add(new Option(n, v));
  return s;
}
function button(label, click) {
  const b = el("button", "", label);
  b.onclick = click;
  return b;
}
async function unpack(s) {
  const bytes = Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
  return JSON.parse(
    await new Response(
      new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
    ).text(),
  );
}
const dataRoot = "data/gpu-rent-all/";
let directory, info, models;
async function readJson(path) {
  const response = await fetch(path, { cache: "no-cache" });
  if (!response.ok) throw Error(path + "（HTTP " + response.status + "）");
  return response.json();
}
async function getModel(model) {
  if (catalogCache.has(model)) return catalogCache.get(model);
  const promise = Promise.all(
    Object.entries(directory[model]).map(async ([layer, path]) => {
      const shard = await readJson(dataRoot + path);
      const rows = await unpack(shard.catalog);
      return rows.map(
        (
          [
            source,
            name,
            group,
            region,
            unit,
            basis,
            first,
            end,
            n,
            url,
            offset,
            length,
          ],
          i,
        ) => ({
          source,
          name,
          group,
          region,
          unit,
          basis,
          first,
          end,
          n,
          url,
          offset,
          length,
          model,
          bundle: layer === "ext" ? 1 : 0,
          id: model + "/" + layer + "/" + i,
          shard,
        }),
      );
    }),
  ).then((parts) => parts.flat());
  // Keep recently opened catalogs for switching back. Active panels retain their own rows.
  if (catalogCache.size >= 5)
    catalogCache.delete(catalogCache.keys().next().value);
  catalogCache.set(model, promise);
  try {
    return await promise;
  } catch (error) {
    if (catalogCache.get(model) === promise) catalogCache.delete(model);
    throw error;
  }
}
async function points(s) {
  if (Array.isArray(s.offset)) return s.offset;
  if (!bodyCache.has(s)) {
    const payload = s.shard.points.slice(s.offset, s.offset + s.length);
    bodyCache.set(
      s,
      unpack(payload).then((data) => {
        if (Array.isArray(data)) return data;
        let d = toTime(s.first);
        return data.v.map((v, i) => {
          if (i) d += data.g[i - 1] * dayMs;
          return [iso(d), v];
        });
      }),
    );
  }
  return bodyCache.get(s);
}
function rank(a, b) {
  return (
    toTime(b.end) - toTime(b.first) - (toTime(a.end) - toTime(a.first)) ||
    b.n - a.n ||
    a.name.localeCompare(b.name)
  );
}
function title(s) {
  return s.source + " · " + s.name;
}
function subtitle(s) {
  return (
    s.group +
    " ｜ " +
    s.region +
    " ｜ " +
    s.first +
    " 至 " +
    s.end +
    " ｜ " +
    num(s.n) +
    " 个观察日"
  );
}
function cutoff(end) {
  if (!months) return "";
  let d = new Date(toTime(end)),
    n = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  d.setUTCDate(
    Math.min(
      n,
      new Date(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0),
      ).getUTCDate(),
    ),
  );
  return iso(+d);
}
function pager(host, start, total, size, go) {
  const prev = button("上一页", () => go(start - size)),
    next = button("下一页", () => go(start + size));
  prev.disabled = start === 0;
  next.disabled = start + size >= total;
  host.replaceChildren(
    prev,
    el(
      "span",
      "",
      total
        ? start + 1 + "–" + Math.min(start + size, total) + " / " + num(total)
        : "0 条",
    ),
    next,
  );
}
function match(s, q) {
  return (
    !q ||
    [s.name, s.source, s.region, s.basis, s.group]
      .join(" ")
      .toLowerCase()
      .includes(q.toLowerCase())
  );
}
function choices(p, start = 0) {
  const q = p.search.value.trim(),
    g = p.group.value,
    items = p.list.filter((s) => (!g || s.group === g) && match(s, q));
  p.choices.replaceChildren();
  const shown = items.slice(start, start + 30);
  for (const group of groups) {
    const entries = shown.filter((s) => s.group === group);
    if (!entries.length) continue;
    p.choices.append(el("h3", "", group));
    for (const s of entries) {
      const lab = el("label", "choice"),
        cb = el("input"),
        txt = el("span", "", title(s));
      cb.type = "checkbox";
      cb.checked = p.selected.has(s.id);
      txt.append(el("small", "", subtitle(s)));
      lab.append(cb, txt);
      p.choices.append(lab);
      cb.onchange = () => {
        if (cb.checked) p.selected.set(s.id, s);
        else p.selected.delete(s.id);
        render(p);
      };
    }
  }
  pager(p.pager, start, items.length, 30, (i) => choices(p, i));
}
function syncExport() {
  document.querySelector("#csv").disabled =
    panels.some((p) => p.configuring || p.rendering || p.failed) ||
    !panels.some((p) => p.rows.some((r) => r.pts.length));
}
async function configure(p, modelChanged) {
  p.configuring = true;
  p.failed = false;
  p.rev++;
  p.rendering = false;
  p.rows = [];
  p.list = [];
  p.selected.clear();
  p.unit.disabled = true;
  p.choices.replaceChildren();
  p.pager.replaceChildren();
  plot(p);
  p.read.textContent = "正在读取 " + p.model.value + "…";
  p.summary.textContent = "选择对比序列";
  syncExport();
  const rev = ++p.config;
  let all;
  try {
    all = await getModel(p.model.value);
  } catch (e) {
    if (rev === p.config) {
      p.failed = true;
      p.configuring = false;
      p.read.replaceChildren(
        el("span", "", "分片读取失败（" + e.message + "）"),
        button("重试", () => configure(p, true)),
      );
      syncExport();
    }
    return;
  }
  if (rev !== p.config) return;
  p.unit.disabled = false;
  if (modelChanged) {
    p.unit.replaceChildren();
    for (const u of [...new Set(all.map((s) => s.unit))].sort(
      (a, b) => Number(b === "USD/GPU·h") - Number(a === "USD/GPU·h"),
    ))
      p.unit.add(new Option(unitName(u), u));
  }
  p.list = all.filter((s) => s.n >= 3 && s.unit === p.unit.value).sort(rank);
  p.selected = new Map();
  const seen = new Set();
  for (const s of p.list) {
    if (seen.has(s.source)) continue;
    p.selected.set(s.id, s);
    seen.add(s.source);
    if (seen.size === 3) break;
  }
  p.search.value = "";
  p.group.value = "";
  choices(p);
  p.configuring = false;
  await render(p);
}
function makePanel(m) {
  const box = el("section", "panel"),
    head = el("div", "panelhead"),
    model = selector(
      "GPU 型号",
      models.map((m) => [m, m]),
    ),
    unit = selector("计价单位", []);
  model.className = "model";
  model.value = m;
  head.append(model, unit);
  const read = el("div", "read"),
    graph = el("div", "graph"),
    svg = svgEl("svg", { role: "img", tabindex: 0 }),
    tip = el("div", "tip");
  tip.hidden = true;
  graph.append(svg, tip);
  const legend = el("div", "legend"),
    picker = el("details", "picker"),
    summary = el("summary"),
    filters = el("div", "filters"),
    search = el("input"),
    group = selector("价格口径", [
      ["", "全部口径"],
      ...groups.map((g) => [g, g]),
    ]);
  search.type = "search";
  search.placeholder = "搜索来源、地区或产品";
  search.setAttribute("aria-label", search.placeholder);
  filters.append(search, group);
  const choice = el("div", "choices"),
    pages = el("div", "pager");
  picker.append(summary, choice, pages);
  box.append(head, read, graph, legend, filters, picker);
  document.querySelector("#panels").append(box);
  const p = {
    model,
    unit,
    svg,
    tip,
    legend,
    read,
    summary,
    search,
    group,
    choices: choice,
    pager: pages,
    list: [],
    selected: new Map(),
    config: 0,
    rev: 0,
    rows: [],
  };
  model.onchange = () => configure(p, true);
  unit.onchange = () => configure(p, false);
  search.oninput = group.onchange = () => {
    picker.open = true;
    choices(p);
  };
  new ResizeObserver(() => {
    if (!p.configuring && !p.failed) plot(p);
  }).observe(graph);
  filters.append(
    button("清空勾选", () => {
      p.selected.clear();
      choices(p);
      render(p);
    }),
  );
  panels.push(p);
  return configure(p, true);
}
async function render(p) {
  if (p.configuring) return;
  p.rendering = true;
  p.failed = false;
  syncExport();
  const revision = ++p.rev,
    chosen = [...p.selected.values()],
    end = chosen
      .map((s) => s.end)
      .sort()
      .pop();
  let start = end ? cutoff(end) : "";
  let rows;
  try {
    rows = await Promise.all(
      chosen.map(async (s) => ({
        s,
        pts: (await points(s)).filter((x) => x[0] >= start),
      })),
    );
  } catch (e) {
    if (revision === p.rev) {
      p.failed = true;
      p.rows = [];
      plot(p);
      p.read.textContent = "价格读取失败（" + e.message + "）";
      p.rendering = false;
      syncExport();
    }
    return;
  }
  if (revision !== p.rev) return;
  p.failed = false;
  p.rows = rows;
  p.summary.textContent =
    "选择对比序列（已选 " + chosen.length + " / " + num(p.list.length) + "）";
  plot(p);
  p.rendering = false;
  syncExport();
}
function plot(p) {
  const { svg, rows } = p;
  svg.replaceChildren();
  p.read.replaceChildren();
  p.legend.replaceChildren();
  p.tip.hidden = true;
  svg.onpointermove = svg.onpointerdown = svg.onkeydown = null;
  const w = Math.floor(svg.clientWidth),
    h = Math.floor(svg.clientHeight);
  if (!w) return;
  svg.setAttribute("viewBox", "0 0 " + w + " " + h);
  svg.setAttribute("aria-label", p.model.value + " 租价走势");
  let lo = Infinity,
    hi = -Infinity,
    first = Infinity,
    end = -Infinity;
  const times = new Set();
  let recent;
  rows.forEach(({ s, pts }, i) => {
    const a = el("div"),
      sw = el("i"),
      t = el("span", "", title(s));
    sw.style.background = colors[i % colors.length];
    t.append(
      el("small", "", subtitle(s) + (pts.length ? "" : " ｜ 窗口内无观察")),
    );
    const method = pts.length ? pts[pts.length - 1][2] || s.basis : s.basis;
    if (method) {
      const details = el("details"),
        label = el("summary", "", "报价说明");
      details.className = "muted";
      details.append(label, el("small", "", method));
      t.append(details);
    }
    a.append(sw, t);
    p.legend.append(a);
    for (const pt of pts) {
      const d = toTime(pt[0]);
      times.add(d);
      first = Math.min(first, d);
      end = Math.max(end, d);
      lo = Math.min(lo, pt[1]);
      hi = Math.max(hi, pt[1]);
      if (!recent || pt[0] > recent.pt[0]) recent = { s, pt };
    }
  });
  if (!recent) {
    p.read.append(
      el(
        "div",
        "minor",
        p.list.length
          ? "勾选序列查看走势"
          : "这个型号和单位暂无三个观察日，可查看下方报价表。",
      ),
    );
    return;
  }
  p.read.append(
    el("strong", "", num(recent.pt[1])),
    el("small", "", unitName(recent.s.unit)),
    el("div", "", recent.pt[0] + " ｜ " + title(recent.s)),
  );
  const span = Math.max(hi - lo, hi * 0.05, 1e-6),
    order = 10 ** Math.floor(Math.log10(span / 3)),
    step =
      ([1, 2, 2.5, 5, 10].find((x) => x * order >= span / 3) || 10) * order;
  const bottom = h - 26,
    left = 44,
    right = w - 10,
    top = 9;
  let low = Math.floor(lo / step) * step,
    high = Math.ceil(hi / step) * step;
  if (high === low) {
    low = Math.max(0, low - step);
    high += step;
  }
  const x = (d) =>
      end === first
        ? (left + right) / 2
        : left + ((d - first) / (end - first)) * (right - left),
    y = (v) => bottom - ((v - low) / (high - low)) * (bottom - top);
  for (let i = 0; i <= Math.round((high - low) / step); i++) {
    let v = low + i * step;
    svg.append(
      svgEl("line", {
        x1: left,
        x2: right,
        y1: y(v),
        y2: y(v),
        stroke: "#dbe4de",
      }),
      svgEl(
        "text",
        { x: left - 6, y: y(v) + 4, class: "axis", "text-anchor": "end" },
        num(+v.toPrecision(7)),
      ),
    );
  }
  let ticks = w > 450 ? 4 : 2;
  for (let i = 0; i < ticks; i++) {
    let d = first + ((end - first) * i) / (ticks - 1);
    svg.append(
      svgEl(
        "text",
        {
          x: x(d),
          y: h - 5,
          class: "axis",
          "text-anchor": i === 0 ? "start" : i === ticks - 1 ? "end" : "middle",
        },
        iso(d),
      ),
    );
    if (end === first) break;
  }
  const lookup = [];
  rows.forEach(({ s, pts }, i) => {
    const c = colors[i % colors.length],
      map = new Map(),
      segments = [];
    let path = "";
    const gaps = info.gaps[JSON.stringify([s.source, s.model, s.name])] || [];
    const breaks = (a, b) =>
      !a ||
      !b ||
      toTime(b[0]) - toTime(a[0]) > 45 * dayMs ||
      gaps.some((d) => a[0] < d && d <= b[0]);
    pts.forEach((pt, j) => {
      const d = toTime(pt[0]),
        start = breaks(pts[j - 1], pt);
      map.set(d, pt);
      path +=
        (start ? "M" : "L") + x(d).toFixed(2) + " " + y(pt[1]).toFixed(2) + " ";
      if (pts.length < 18 || (start && breaks(pt, pts[j + 1])))
        segments.push(
          svgEl("circle", { cx: x(d), cy: y(pt[1]), r: 2.1, fill: c }),
        );
    });
    lookup.push(map);
    svg.append(
      svgEl("path", {
        d: path,
        fill: "none",
        stroke: c,
        "stroke-width": 2,
        "stroke-linejoin": "round",
      }),
    );
    for (const circle of segments) svg.append(circle);
  });
  const dates = [...times].sort((a, b) => a - b),
    guide = svgEl("g", {});
  svg.append(guide);
  let active = dates.length - 1;
  function inspect(i) {
    active = i;
    const dt = dates[i],
      xx = x(dt);
    guide.replaceChildren(
      svgEl("line", {
        x1: xx,
        x2: xx,
        y1: top,
        y2: bottom,
        stroke: "#637f71",
        "stroke-dasharray": "3 3",
      }),
    );
    p.tip.replaceChildren(el("b", "", iso(dt)));
    rows.forEach(({ s }, j) => {
      const pt = lookup[j].get(dt);
      if (!pt) return;
      guide.append(
        svgEl("circle", {
          cx: xx,
          cy: y(pt[1]),
          r: 3,
          fill: colors[j % colors.length],
        }),
      );
      p.tip.append(el("div", "", title(s) + "　" + pt[1]));
    });
    p.tip.hidden = false;
    p.tip.style.left =
      Math.max(0, Math.min(xx + 8, w - p.tip.offsetWidth)) + "px";
  }
  function move(e) {
    const dx = e.clientX - svg.getBoundingClientRect().left;
    let l = 0,
      r = dates.length - 1;
    while (l < r) {
      const m = (l + r) >> 1;
      if (x(dates[m]) < dx) l = m + 1;
      else r = m;
    }
    inspect(
      l > 0 && Math.abs(x(dates[l - 1]) - dx) < Math.abs(x(dates[l]) - dx)
        ? l - 1
        : l,
    );
  }
  svg.onpointermove = svg.onpointerdown = move;
  svg.onpointerleave = svg.onblur = () => {
    guide.replaceChildren();
    p.tip.hidden = true;
  };
  svg.onkeydown = (e) => {
    if (["ArrowRight", "ArrowLeft"].includes(e.key)) {
      e.preventDefault();
      inspect(
        Math.max(
          0,
          Math.min(
            dates.length - 1,
            active + (e.key === "ArrowRight" ? 1 : -1),
          ),
        ),
      );
    }
  };
}
function csv(entries, filename) {
  const rows = [
    [
      "型号",
      "来源",
      "产品或指数",
      "口径",
      "地区",
      "单位",
      "日期",
      "价格",
      "观察说明",
      "出处",
      "出处类型",
    ],
  ];
  for (const { s, pts } of entries)
    for (const [d, v, b, u] of pts)
      rows.push([
        s.model,
        s.source,
        s.name,
        s.group,
        s.region,
        s.unit,
        d,
        v,
        b || s.basis,
        u || s.url,
        s.bundle > 0 && !u
          ? "系列主来源（逐日原始记录见本地 Parquet）"
          : "观察记录出处",
      ]);
  const content = rows
    .map((r) =>
      r.map((x) => '"' + String(x ?? "").replaceAll('"', '""') + '"').join(","),
    )
    .join("\r\n");
  const url = URL.createObjectURL(
    new Blob(["\ufeff", content], { type: "text/csv;charset=utf-8" }),
  );
  const a = el("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
document.querySelector("#csv").onclick = () => {
  const unique = new Map();
  for (const p of panels)
    for (const obj of p.rows) {
      const existing = unique.get(obj.s.id);
      if (!existing || obj.pts.length > existing.pts.length)
        unique.set(obj.s.id, obj);
    }
  csv([...unique.values()], "GPU租价走势.csv");
};
for (const b of document.querySelectorAll("[data-range]"))
  b.onclick = () => {
    months = +b.dataset.range;
    for (const c of document.querySelectorAll("[data-range]"))
      c.setAttribute("aria-pressed", String(c === b));
    panels.forEach(render);
  };
async function init() {
  const index = await readJson(dataRoot + "index.json");
  directory = index.models;
  info = { ...index.summary, gaps: index.gaps };
  models = Object.keys(directory).sort((a, b) =>
    a.localeCompare(b, "en", { numeric: true }),
  );
  document.querySelector("#archive-count").textContent = " " + info.archiveSources + " 个";
  showSources(index.sources);
  const shortModel = selector(
      "报价表型号",
      models.map((m) => [m, m]),
    ),
    shortUnit = selector("报价表单位", []),
    shortSearch = el("input");
  shortSearch.type = "search";
  shortSearch.placeholder = "筛选来源、产品或地区";
  shortSearch.setAttribute("aria-label", shortSearch.placeholder);
  shortModel.value = "B300";
  const shortExport = button("下载报价表 CSV", () =>
    csv(
      shortList.map((s) => ({ s, pts: s.offset })),
      "GPU少量观察报价.csv",
    ),
  );
  let shortList = [],
    shortRevision = 0;
  async function shortTable(start = 0, resetUnit = false) {
    shortExport.disabled = true;
    const revision = ++shortRevision;
    shortUnit.disabled = shortSearch.disabled = true;
    const host = document.querySelector("#shorts");
    host.textContent = "正在读取报价…";
    let list;
    try {
      list = (await getModel(shortModel.value)).filter((s) => s.n <= 2);
    } catch (e) {
      if (revision === shortRevision)
        host.replaceChildren(
          el("span", "", "报价读取失败（" + e.message + "）"),
          button("重试", () => shortTable(0, true)),
        );
      return;
    }
    if (revision !== shortRevision) return;
    shortUnit.disabled = shortSearch.disabled = false;
    if (resetUnit) {
      shortUnit.replaceChildren(new Option("全部单位", ""));
      for (const u of new Set(list.map((s) => s.unit)))
        shortUnit.add(new Option(unitName(u), u));
    }
    shortList = list
      .filter(
        (s) =>
          (!shortUnit.value || s.unit === shortUnit.value) &&
          match(s, shortSearch.value),
      )
      .sort(
        (a, b) =>
          b.end.localeCompare(a.end) || a.source.localeCompare(b.source),
      );
    const table = el("table"),
      thead = el("thead"),
      tr = el("tr");
    for (const t of ["来源与产品", "口径与地区", "观察日", "报价"])
      tr.append(el("th", "", t));
    thead.append(tr);
    table.append(thead);
    const body = el("tbody");
    for (const s of shortList.slice(start, start + 20))
      for (const [d, v, b] of s.offset) {
        const row = el("tr");
        for (const [n, t] of [
          title(s),
          s.group + " ｜ " + s.region,
          d,
          num(v) + " " + unitName(s.unit),
        ].entries())
          row.append(el("td", n === 3 ? "num" : "", t));
        row.title = b || s.basis;
        if (s.source === "SemiAnalysis 11 月快报" && s.name.includes("SpaceX"))
          row.firstChild.append(el("div", "muted", row.title));
        body.append(row);
      }
    table.append(body);
    const pages = el("div", "pager");
    pager(pages, start, shortList.length, 20, (i) => shortTable(i));
    host.replaceChildren(table, pages);
    shortExport.disabled = !shortList.length;
  }
  shortModel.onchange = () => shortTable(0, true);
  shortUnit.onchange = shortSearch.oninput = () => shortTable();
  document
    .querySelector("#shortFilters")
    .append(shortModel, shortUnit, shortSearch, shortExport);
  document.querySelector("#summary").textContent =
    num(info.sources) +
    " 个来源　·　" +
    info.start +
    " 至 " +
    info.end +
    "　·　" +
    num(info.models) +
    " 个型号及分类　·　" +
    num(info.series) +
    " 条序列　·　" +
    num(info.points) +
    " 个价格观察" +
    (info.syncedAt ? "　·　同步于 " + info.syncedAt : "");
  await Promise.all([
    makePanel("B300"),
    makePanel("H100"),
    shortTable(0, true),
  ]);
  document.body.dataset.ready = "yes";
}
function showSources(rows) {
  const sources = new Map();
  for (const [name, group, series] of rows)
    sources.set(name, (sources.get(name) || 0) + series);
  const host = document.querySelector("#source-list");
  for (const [name, series] of sources)
    host.append(el("div", "", name + " · " + num(series) + " 条序列"));
  document.querySelector("#source-summary").textContent =
    "查看全部 " + sources.size + " 个来源及序列数";
}
async function loadContracts() {
  const status = document.querySelector("#deal-status"),
    select = document.querySelector("#deal-model");
  status.hidden = false;
  status.textContent = "正在读取合约…";
  try {
    const deals = await readJson("data/gpu-contracts.json");
    const names = [...new Set(deals.map((d) => d.model))].sort();
    select.replaceChildren(
      new Option("全部型号", ""),
      ...names.map((n) => new Option(n, n)),
    );
    function draw() {
      const rows = deals
        .filter((d) => !select.value || d.model === select.value)
        .map((d) => {
          const row = el("tr"),
            who = el("td", "", d.date),
            what = el("td", "", d.model + " · " + d.term),
            price = el("td");
          who.append(el("span", "secondary", d.party));
          what.append(el("span", "secondary", "地区：" + d.region));
          price.append(
            el("strong", "", d.price),
            el("span", "secondary", "单位：" + d.unit),
            el("span", "secondary", d.basis),
          );
          for (const [label, url] of d.links) {
            const a = el("a", "", label);
            a.href = url;
            price.append(a, " ");
          }
          row.append(who, what, price);
          return row;
        });
      document.querySelector("#contracts tbody").replaceChildren(...rows);
      status.textContent = rows.length + " 条合约记录";
    }
    select.onchange = draw;
    select.disabled = false;
    draw();
  } catch (e) {
    status.replaceChildren(
      el("span", "", "合约读取失败（" + e.message + "）"),
      button("重试", loadContracts),
    );
  }
}
const watcher = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting)) {
    watcher.disconnect();
    loadContracts();
  }
});
init()
  .then(() => watcher.observe(document.querySelector("#disclosures")))
  .catch((e) => {
    document.querySelector("#summary").textContent =
      "目录读取失败（" + e.message + "）";
    document
      .querySelector("#summary")
      .append(button("重新加载", () => location.reload()));
  });
