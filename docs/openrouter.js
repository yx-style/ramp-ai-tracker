"use strict";
const $ = id => document.getElementById(id);
let weeks, visible, series, kind = "author", metric = "share", cursor;
const colors = ["#AB2A25", "#202124", "#79797d"];
const last = arr => arr[arr.length - 1];
const percent = value => value && value < 0.0001 ? "<0.01%" : (100 * value).toFixed(2) + "%";
const weekLabel = w => w.start + " 至 " + w.end.slice(5);
const scope = () => $("scope").value;
const entries = w => w?.[scope()]?.[kind] || [];

function volume(value) {
  for (const [base, suffix] of [[1e12, "T"], [1e9, "B"], [1e6, "M"], [1e3, "K"]]) {
    if (value >= base) return +(value / base).toFixed(2) + suffix;
  }
  return String(value);
}

function node(tag, text, className) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
}

function overview() {
  const complete = weeks.filter(item => item.full);
  const count = complete.length;
  const w = last(complete) || last(weeks);
  const prior = weeks[weeks.indexOf(w) - 1];
  $("status").textContent = `${count ? "完整榜" : "周图"}最新周 ${weekLabel(w)} UTC · 完整榜 ${count} 周 · 历史周图 ${weeks.length} 周`;
  $("scope").options[0].disabled = !count;
  $("scope").value = count ? "full" : "top9";
  function card(label, value, note, highlight = false) {
    const el = node("div", "", highlight ? "kpi hl" : "kpi");
    el.append(node("div", label, "k"), node("div", value, "v"), node("div", note, "n"));
    $("kpis").append(el);
  }
  const change = prior ? 100 * (w.total / prior.total - 1) : null;
  card("公开榜 token 总量", volume(w.total),
    prior ? `较上周 ${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : weekLabel(w), true);
  const first = (w.full || w.top9).model[0];
  card("模型第一 · " + first.name.split("/")[1], percent(first.share), volume(first.tokens) + " tokens");
  const author = (w.full || w.top9).author[0];
  card((w.full ? "完整榜" : "前 9 模型") + "厂商第一 · " + author.name,
    percent(author.share), volume(author.tokens) + " tokens");
}

function reset() {
  const currentWeek = $("week").value;
  const available = weeks.filter(w => w[scope()]);
  $("week").replaceChildren(...available.slice().reverse().map(w => new Option(weekLabel(w), w.start)));
  if (available.some(w => w.start === currentWeek)) $("week").value = currentWeek;
  const names = new Set(available.slice().reverse().flatMap(w => entries(w).map(row => row.name)));
  $("series").replaceChildren(new Option("所选周前 3 名", ""), ...Array.from(names, name => new Option(name, name)));
  $("search").value = "";
  render();
}

function table() {
  const index = weeks.findIndex(w => w.start === $("week").value);
  const week = weeks[index];
  const label = kind === "author" ? "厂商" : "模型";
  const previous = new Map(entries(weeks[index - 1]).map(row => [row.name, row]));
  const rows = entries(week);
  $("heading").textContent = label + "周榜";
  $("name").textContent = label;
  $("source").textContent = week[scope()].source;
  const query = $("search").value.toLowerCase().trim();
  const matches = rows.filter(row => row.name.toLowerCase().includes(query));
  const coverage = scope() === "top9" ? "前 9 模型覆盖 " + percent(1 - week.others / week.total)
    : `快照 ${week.full.snapshot_count} 项 · ${week.full.model.length} 个正用量变体 · ${week.full.author.length} 个作者`;
  $("summary").textContent = `全榜 ${volume(week.total)} tokens · ${coverage}。末列为份额变化（百分点）。` +
    (matches.length ? "点击名称查看走势。" : "没有匹配结果。");
  const body = $("rows");
  body.replaceChildren();
  for (const row of matches) {
    const tr = body.insertRow();
    const prior = previous.get(row.name);
    const delta = prior ? (row.share - prior.share) * 100 : null;
    tr.insertCell().textContent = row.rank;
    const button = node("button", row.name);
    button.onclick = () => {
      $("series").value = row.name;
      render();
      $("charts").scrollIntoView();
    };
    tr.insertCell().append(button);
    const amount = tr.insertCell();
    amount.textContent = volume(row.tokens);
    amount.title = row.tokens.toLocaleString("en-US");
    tr.insertCell().textContent = percent(row.share);
    tr.insertCell().textContent = prior ? (delta > 0 ? "+" : "") + delta.toFixed(2) : "—";
    if (row.name === $("series").value) tr.className = "focus";
  }
  if (!query && scope() === "top9") {
    const tr = body.insertRow();
    for (const text of ["—", "Others", volume(week.others), percent(week.others / week.total), "—"]) {
      tr.insertCell().textContent = text;
    }
  }
}

function render() {
  const selected = weeks.find(w => w.start === $("week").value);
  const names = $("series").value ? [$("series").value] : entries(selected).slice(0, 3).map(row => row.name);
  const available = weeks.filter(w => w[scope()]);
  const start = weeks.indexOf(available[0]);
  const end = weeks.indexOf(last(available));
  visible = weeks.slice(start, end + 1).slice(-Number($("period").value));
  series = names.map(name => ({
    name, points: visible.map(w => entries(w).find(row => row.name === name))
  }));
  let note = scope() === "top9"
    ? (kind === "author" ? "只汇总每周前 9 个模型，厂商排名按入榜用量计算。" : "只显示每周前 9 个模型。") +
      "份额以含 Others 的全榜为分母，未入榜时留空。"
    : "按完整榜统计，缺少完整明细的周留空。";
  if (visible.length === 1) note += "目前仅有一周，图中显示单点。可切换至历史周图查看前 9 个模型的走势。";
  $("coverage").textContent = note;
  table();
  draw();
}

function draw() {
  if (!visible || $("charts").hidden) return;
  const svg = $("plot");
  const width = svg.clientWidth, height = svg.clientHeight;
  const left = 55, right = width - 16, top = 16, bottom = height - 32;
  const n = visible.length;
  const x = i => n === 1 ? (left + right) / 2 : left + (right - left) * i / (n - 1);
  const value = row => metric === "share" ? 100 * row.share : row[metric];
  const values = series.flatMap(s => s.points.filter(Boolean).map(value));
  const peak = Math.max(...values, 0);
  const rank = metric === "rank";
  const scale = 10 ** Math.floor(Math.log10(peak || 1));
  const max = rank ? Math.max(2, peak) : Math.ceil(peak / scale * 2) * scale / 2 || 1;
  const y = v => top + (bottom - top) * (rank ? (v - 1) / (max - 1) : 1 - v / max);
  const format = v => rank ? "#" + Math.round(v) : metric === "tokens" ? volume(Math.round(v)) :
    Number(v.toPrecision(3)) + "%";
  function add(tag, attrs, label) {
    const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const key in attrs) e.setAttribute(key, attrs[key]);
    if (label != null) e.textContent = label;
    svg.append(e);
    return e;
  }
  svg.replaceChildren();
  const ticks = rank ? Math.min(4, max - 1) : 4;
  for (let i = 0; i <= ticks; i++) {
    const v = rank ? 1 + Math.round((max - 1) * i / ticks) : max * i / ticks;
    add("line", {x1:left, x2:right, y1:y(v), y2:y(v), class:"grid"});
    add("text", {x:left - 8, y:y(v) + 4, "text-anchor":"end"}, format(v));
  }
  const labels = Math.min(n, Math.max(2, Math.floor((right - left) / 92) + 1));
  for (let i = 0; i < labels; i++) {
    const idx = Math.round(i * (n - 1) / Math.max(1, labels - 1));
    const anchor = labels === 1 ? "middle" : i === 0 ? "start" : i === labels - 1 ? "end" : "middle";
    add("text", {x:x(idx), y:height - 8, "text-anchor":anchor}, visible[idx].start);
  }
  if (!values.length) {
    add("text", {x:width / 2, y:height / 2, "text-anchor":"middle"}, "本时段无记录，可切换至全部历史");
  }
  series.forEach(({points}, j) => {
    let path = "";
    points.forEach((row, i) => {
      if (!row) return;
      const px = x(i), py = y(value(row));
      path += (points[i - 1] ? "L" : "M") + px + "," + py;
      add("circle", {cx:px, cy:py, r:n === 1 ? 5 : 2.7, fill:colors[j]});
    });
    add("path", {d:path, stroke:colors[j], "stroke-width":2, fill:"none"});
  });
  const line = add("line", {class:"xhair", y1:top, y2:bottom, "stroke-dasharray":"3 4"});
  function inspect(index) {
    cursor = Math.min(n - 1, Math.max(0, index));
    line.setAttribute("x1", x(cursor));
    line.setAttribute("x2", x(cursor));
    $("legend").replaceChildren(node("strong", visible[cursor].start));
    series.forEach(({name, points}, j) => {
      const row = points[cursor];
      const text = !row ? "—" : metric === "share" ? percent(row.share) : format(value(row));
      const label = node("span", name + "  " + text);
      const swatch = node("i", "");
      swatch.style.borderColor = colors[j];
      label.prepend(swatch);
      $("legend").append(label);
    });
  }
  const picked = visible.findIndex(w => w.start === $("week").value);
  const initial = picked < 0 ? n - 1 : picked;
  inspect(initial);
  svg.onpointermove = e => inspect(Math.round((e.clientX - svg.getBoundingClientRect().left - left) * (n - 1) / (right - left)));
  svg.onpointerleave = () => inspect(initial);
  svg.onkeydown = e => {
    if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
    e.preventDefault();
    inspect(cursor + (e.key === "ArrowLeft" ? -1 : 1));
  };
}

async function start() {
  const response = await fetch("data/openrouter.json");
  if (!response.ok) throw new Error(response.status);
  weeks = (await response.json()).weeks;
  overview();
  $("charts").hidden = false;
  for (const group of ["kind", "metric"]) {
    const buttons = $(group).querySelectorAll("button");
    for (const button of buttons) button.onclick = () => {
      for (const b of buttons) b.setAttribute("aria-pressed", b === button);
      if (group === "kind") {
        kind = button.value;
        reset();
      } else {
        metric = button.value;
        draw();
      }
    };
  }
  $("scope").onchange = reset;
  $("series").onchange = render;
  $("week").onchange = () => {
    if (!visible.some(w => w.start === $("week").value)) $("period").value = "0";
    render();
  };
  $("period").onchange = () => {
    if (!weeks.slice(-Number($("period").value)).some(w => w.start === $("week").value)) {
      $("week").selectedIndex = 0;
    }
    render();
  };
  $("search").oninput = table;
  reset();
  new ResizeObserver(draw).observe($("plot"));
}
start().catch(error => {
  $("status").textContent = "周榜读取失败，请刷新页面或下载 CSV。";
  console.error(error);
});
