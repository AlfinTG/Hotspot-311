// Charts drawn by hand: dark, quiet, zero baseline, every number clickable.
import {formatDay} from "./normalize.js";

const NS = "http://www.w3.org/2000/svg";
const countFormat = new Intl.NumberFormat("en-US");

export const formatCount = value => countFormat.format(value || 0);
export const formatShare = value => Math.round((value || 0) * 100) + "%";

/** Bars start at zero. Width is the true share of the largest bar. */
export function barPercent(value, max) {
  if (!(max > 0)) return 0;
  return value / max * 100;
}

/** Map shade: five steps of one green ramp. */
export function mapShade(value, max) {
  if (!(value > 0) || !(max > 0)) return 0.07;
  const ratio = Math.min(1, value / max);
  return 0.16 + Math.round(ratio * 4) / 4 * 0.78;
}

function svgNode(tag, attrs = {}, text) {
  const node = document.createElementNS(NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  if (text !== undefined) node.textContent = text;
  return node;
}

function empty(target, message) {
  const line = document.createElement("p");
  line.className = "no-data";
  line.textContent = message;
  target.replaceChildren(line);
}

/** The city file has some names in capitals. Show them in sentence case. */
export function prettyName(text) {
  if (!text) return text;
  const letters = text.replace(/[^A-Za-z]/g, "");
  if (!letters || letters !== letters.toUpperCase()) return text;
  return text.toLowerCase().replace(/(^|[\s/(])([a-z])/g, (match, lead, letter) => lead + letter.toUpperCase());
}

function measureShare(entry, measure, measureTotal) {
  if (!measureTotal) return "0%";
  return formatShare(entry[measure] / measureTotal) + " of " + measure;
}

function rankRow({rank, value, raw, label, note, share, max, selected, onPick}) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "rank-row" + (selected ? " is-selected" : "");
  button.setAttribute("aria-pressed", String(Boolean(selected)));
  button.title = label + ": " + formatCount(value) + " rows";

  const number = document.createElement("span");
  number.className = "rank-num";
  number.textContent = rank + ".";

  const text = document.createElement("span");
  text.className = "rank-text";
  const name = document.createElement("span");
  name.className = "rank-name";
  name.textContent = label;
  const shareText = document.createElement("span");
  shareText.className = "rank-share";
  shareText.textContent = share;
  text.append(name, shareText);

  const total = document.createElement("span");
  total.className = "rank-value";
  total.textContent = formatCount(value);

  const bar = document.createElement("span");
  bar.className = "rank-bar";
  const fill = document.createElement("span");
  fill.style.width = barPercent(value, max).toFixed(2) + "%";
  bar.append(fill);

  const noteLine = document.createElement("span");
  noteLine.className = "rank-note";
  noteLine.textContent = note || "";

  button.append(number, text, total, bar, noteLine);
  button.addEventListener("click", () => onPick(raw));
  item.append(button);
  return item;
}

export function renderBoroughs(target, entries, {selected = "", measure = "open", onPick}) {
  if (!entries.length) {
    empty(target, "No boroughs in this view.");
    return;
  }
  const max = Math.max(1, ...entries.map(entry => entry[measure]));
  const measureTotal = entries.reduce((sum, entry) => sum + entry[measure], 0);
  target.replaceChildren(...entries.map((entry, index) => rankRow({
    rank: index + 1,
    value: entry[measure],
    raw: entry.borough,
    label: entry.borough,
    share: measureShare(entry, measure, measureTotal),
    note: entry.topProblem
      ? prettyName(entry.topProblem) + " · " + formatCount(entry.topProblemCount)
      : "",
    max,
    selected: entry.borough === selected,
    onPick,
  })));
}

export function renderProblems(target, entries, {selected = "", measure = "open", onPick}) {
  if (!entries.length) {
    empty(target, "No problem types in this view.");
    return;
  }
  const max = Math.max(1, ...entries.map(entry => entry[measure]));
  const measureTotal = entries.reduce((sum, entry) => sum + entry[measure], 0);
  target.replaceChildren(...entries.map((entry, index) => rankRow({
    rank: index + 1,
    value: entry[measure],
    raw: entry.problem,
    label: prettyName(entry.problem),
    share: measureShare(entry, measure, measureTotal),
    note: entry.total === entry[measure]
      ? formatCount(entry.total) + " rows"
      : formatCount(entry.total) + " rows in total",
    max,
    selected: entry.problem === selected,
    onPick,
  })));
}

const ANALYTICS_COLORS = ["#6366F1", "#38BDF8", "#14B8A6", "#A78BFA", "#64748B", "#818CF8", "#2DD4BF"];

function analyticsColor(label) {
  let hash = 0;
  for (const char of String(label)) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return ANALYTICS_COLORS[hash % ANALYTICS_COLORS.length];
}

/** Compact, keyboard-accessible donut with a legend derived from the current filter. */
export function renderDonut(target, entries, {selected = "", onPick}) {
  const rows = entries.filter(entry => entry.open > 0);
  if (!rows.length) return empty(target, "No open complaints in this view.");
  const total = rows.reduce((sum, entry) => sum + entry.open, 0);
  const svg = svgNode("svg", {viewBox: "0 0 180 180", class: "donut-svg", role: "group", "aria-label": "Open complaints by borough. Select a legend item to filter."});
  svg.append(svgNode("circle", {cx: 90, cy: 90, r: 57, class: "donut-track"}));
  let offset = 0;
  for (const entry of rows) {
    const length = total ? entry.open / total * 358 : 0;
    const segment = svgNode("circle", {
      cx: 90, cy: 90, r: 57,
      class: "donut-segment" + (entry.borough === selected ? " is-selected" : ""),
      stroke: analyticsColor(entry.borough),
      "stroke-dasharray": `${Math.max(0, length - 1.5).toFixed(3)} ${(360 - length).toFixed(3)}`,
      "stroke-dashoffset": (-offset).toFixed(3),
      tabindex: "0", role: "button", "aria-pressed": String(entry.borough === selected),
      "aria-label": `${entry.borough || "Unknown"}: ${formatCount(entry.open)} open complaints, ${formatShare(entry.open / total)}`,
    });
    segment.append(svgNode("title", {}, `${entry.borough || "Unknown"}: ${formatCount(entry.open)} open (${formatShare(entry.open / total)})`));
    segment.addEventListener("click", () => onPick(entry.borough));
    segment.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onPick(entry.borough); }
    });
    svg.append(segment);
    offset += length;
  }
  svg.append(
    svgNode("text", {x: 90, y: 84, "text-anchor": "middle", class: "donut-total"}, formatCount(total)),
    svgNode("text", {x: 90, y: 103, "text-anchor": "middle", class: "donut-caption"}, "open"),
  );
  const legend = document.createElement("div");
  legend.className = "donut-legend";
  for (const entry of rows) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "donut-legend-item" + (entry.borough === selected ? " is-selected" : "");
    button.title = `${entry.borough || "Unknown"}: ${formatCount(entry.open)} open complaints`;
    const dot = document.createElement("i");
    dot.style.background = analyticsColor(entry.borough);
    const name = document.createElement("span");
    name.textContent = entry.borough || "Unknown";
    const value = document.createElement("strong");
    value.textContent = `${formatCount(entry.open)} · ${formatShare(entry.open / total)}`;
    button.append(dot, name, value);
    button.addEventListener("click", () => onPick(entry.borough));
    legend.append(button);
  }
  const layout = document.createElement("div");
  layout.className = "donut-layout";
  layout.append(svg, legend);
  target.replaceChildren(layout);
}

/** Ranked horizontal bars keep long civic-service names readable. */
export function renderProblemBars(target, entries, {selected = "", onPick}) {
  if (!entries.length) return empty(target, "No complaint types in this view.");
  const max = Math.max(1, ...entries.map(entry => entry.open));
  const list = document.createElement("div");
  list.className = "problem-bars";
  for (const entry of entries) {
    const row = document.createElement("button");
    row.type = "button";
    row.className = "problem-bar-row" + (entry.problem === selected ? " is-selected" : "");
    row.title = `${prettyName(entry.problem) || "Not stated"}: ${formatCount(entry.open)} open complaints`;
    const label = document.createElement("span");
    label.className = "problem-bar-label";
    label.textContent = prettyName(entry.problem) || "Not stated";
    const track = document.createElement("span");
    track.className = "problem-bar-track";
    const fill = document.createElement("span");
    fill.className = "problem-bar-fill";
    fill.style.width = `${barPercent(entry.open, max).toFixed(2)}%`;
    track.append(fill);
    const count = document.createElement("strong");
    count.textContent = formatCount(entry.open);
    row.append(label, track, count);
    row.addEventListener("click", () => onPick(entry.problem));
    list.append(row);
  }
  target.replaceChildren(list);
}

function groupedTrend(entries, granularity) {
  if (granularity !== "weekly") return entries;
  const groups = new Map();
  for (const entry of entries) {
    const day = new Date(entry.day + "T00:00:00Z");
    const shift = (day.getUTCDay() + 6) % 7;
    day.setUTCDate(day.getUTCDate() - shift);
    const key = day.toISOString().slice(0, 10);
    const group = groups.get(key) || {day: key, created: 0, resolved: 0};
    group.created += entry.created || 0;
    group.resolved += entry.resolved || 0;
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** Actual opened and resolved timestamps, displayed without interpolation. */
export function renderTrendChart(target, entries, {granularity = "daily", onGranularityChange}) {
  const rows = groupedTrend(entries, granularity);
  if (rows.length < 2) return empty(target, "Not enough dated records for a trend.");
  const width = Math.max(300, target.clientWidth || 440);
  const height = 178;
  const left = 32, right = 14, top = 20, floor = 136;
  const max = Math.max(1, ...rows.flatMap(row => [row.created || 0, row.resolved || 0]));
  const step = (width - left - right) / Math.max(1, rows.length - 1);
  const point = (value, index) => [left + step * index, floor - ((value || 0) / max) * (floor - top)];
  const pathFor = field => rows.map((row, index) => `${index ? "L" : "M"}${point(row[field], index).map(n => n.toFixed(1)).join(" ")}`).join(" ");
  const svg = svgNode("svg", {viewBox: `0 0 ${width} ${height}`, class: "trend-svg", role: "img", "aria-label": `${granularity} complaint trend for new and resolved complaints.`});
  for (const ratio of [0, .5, 1]) svg.append(svgNode("line", {x1: left, x2: width - right, y1: floor - ratio * (floor - top), y2: floor - ratio * (floor - top), class: "trend-grid"}));
  for (const [field, color, label] of [["created", "#6366F1", "New"], ["resolved", "#14B8A6", "Resolved"]]) {
    const path = svgNode("path", {d: pathFor(field), class: "trend-line", stroke: color});
    path.append(svgNode("title", {}, label));
    svg.append(path);
    rows.forEach((row, index) => {
      const [x, y] = point(row[field], index);
      const dot = svgNode("circle", {cx: x.toFixed(1), cy: y.toFixed(1), r: 2.6, fill: color, class: "trend-point"});
      dot.append(svgNode("title", {}, `${row.day}: ${label.toLowerCase()} ${formatCount(row[field] || 0)}`));
      svg.append(dot);
    });
  }
  const first = rows[0].day, last = rows[rows.length - 1].day;
  svg.append(svgNode("text", {x: left, y: 160, class: "trend-axis"}, first), svgNode("text", {x: width - right, y: 160, "text-anchor": "end", class: "trend-axis"}, last));
  const controls = document.createElement("div");
  controls.className = "trend-controls";
  for (const option of ["daily", "weekly"]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "trend-toggle" + (option === granularity ? " is-active" : "");
    button.textContent = option[0].toUpperCase() + option.slice(1);
    button.setAttribute("aria-pressed", String(option === granularity));
    button.addEventListener("click", () => onGranularityChange(option));
    controls.append(button);
  }
  const legend = document.createElement("p");
  legend.className = "trend-legend";
  legend.append("New ");
  const newDot = document.createElement("i"); newDot.style.background = "#6366F1";
  const resolvedDot = document.createElement("i"); resolvedDot.style.background = "#14B8A6";
  legend.replaceChildren(newDot, document.createTextNode(" New"), resolvedDot, document.createTextNode(" Resolved"));
  target.replaceChildren(controls, svg, legend);
}

export const MAP_SHAPES = [
  {name: "Bronx", path: "M188 20 L330 30 L368 78 L344 132 L268 138 L212 108 L186 62 Z", label: [270, 82]},
  {name: "Manhattan", path: "M156 118 L196 112 L210 214 L200 300 L170 316 L156 244 L148 168 Z", label: [179, 212]},
  {name: "Queens", path: "M252 148 L344 140 L396 190 L406 268 L360 304 L288 296 L256 232 Z", label: [330, 220]},
  {name: "Brooklyn", path: "M212 306 L352 300 L372 356 L306 392 L228 384 L196 344 Z", label: [286, 346]},
  {name: "Staten Island", path: "M70 322 L160 330 L172 378 L104 400 L58 372 Z", label: [110, 360]},
];

export function renderMap(target, entries, {selected = "", measure = "open", onPick}) {
  const byName = new Map(entries.map(entry => [entry.borough, entry]));
  const max = Math.max(1, ...MAP_SHAPES.map(shape => {
    const entry = byName.get(shape.name);
    return entry ? entry[measure] : 0;
  }));
  const chart = svgNode("svg", {
    viewBox: "0 0 440 420",
    role: "group",
    "aria-label": "Borough map. Click a borough to filter.",
  });

  for (const shape of MAP_SHAPES) {
    const entry = byName.get(shape.name);
    const value = entry ? entry[measure] : 0;
    const ratio = mapShade(value, max);
    const path = svgNode("path", {
      d: shape.path,
      class: "map-shape" + (shape.name === selected ? " is-selected" : ""),
      fill: "#57D98A",
      "fill-opacity": ratio.toFixed(2),
      tabindex: "0",
      role: "button",
      "aria-pressed": String(shape.name === selected),
      "aria-label": shape.name + ": " + formatCount(value) + " " + measure + " requests",
    });
    path.append(svgNode("title", {}, shape.name + ": " + formatCount(value) + " " + measure));
    path.addEventListener("click", () => onPick(shape.name));
    path.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onPick(shape.name);
      }
    });

    const light = ratio > 0.5;
    chart.append(
      path,
      svgNode("text", {
        x: shape.label[0], y: shape.label[1], "text-anchor": "middle",
        class: "map-label" + (light ? " is-dark" : ""),
      }, shape.name),
      svgNode("text", {
        x: shape.label[0], y: shape.label[1] + 16, "text-anchor": "middle",
        class: "map-count" + (light ? " is-dark" : ""),
      }, formatCount(value)),
    );
  }
  target.replaceChildren(chart);
}

/** Four age bands rendered as a compact line chart with subtle area fill. */
export function renderAgeBands(target, entries, {selected = "", onPick}) {
  if (!entries.length) {
    empty(target, "No open cases in this view.");
    return;
  }

  const draw = animate => {
    const measured = target.clientWidth || 420;
    const width = Math.max(300, Math.round(measured));
    const height = 148;
    const left = 34;
    const right = 24;
    const top = 26;
    const floor = 120;
    const plotW = Math.max(80, width - left - right);
    const plotH = floor - top;
    const max = Math.max(1, ...entries.map(entry => entry.total));
    const step = entries.length > 1 ? plotW / (entries.length - 1) : 0;

    const points = entries.map((entry, index) => {
      const x = entries.length > 1 ? left + index * step : left + plotW / 2;
      const y = floor - (plotH * entry.total) / max;
      return {entry, x, y};
    });

    const gradId = "age-area-grad-" + Math.random().toString(36).slice(2, 7);
    const chart = svgNode("svg", {
      viewBox: `0 0 ${width} ${height}`,
      width: String(width),
      height: String(height),
      class: animate ? "age-svg is-entering" : "age-svg",
      role: "group",
      "aria-label": "Open cases by age. Click a category to filter.",
    });

    const defs = svgNode("defs");
    const grad = svgNode("linearGradient", {id: gradId, x1: "0", y1: "0", x2: "0", y2: "1"});
    grad.append(
      svgNode("stop", {offset: "0%", "stop-color": "var(--age-stroke)", "stop-opacity": "0.18"}),
      svgNode("stop", {offset: "100%", "stop-color": "var(--age-stroke)", "stop-opacity": "0"}),
    );
    defs.append(grad);
    chart.append(defs);

    // Subtle dashed horizontal grid lines (baseline, mid, top)
    for (const ratio of [0, 0.5, 1]) {
      const gy = floor - plotH * ratio;
      chart.append(svgNode("line", {
        x1: left,
        x2: width - right,
        y1: gy,
        y2: gy,
        class: ratio === 0 ? "age-rule" : "age-grid",
      }));
    }

    const lineD = points.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(" ");
    const areaD = `${lineD} L ${points[points.length - 1].x.toFixed(1)} ${floor} L ${points[0].x.toFixed(1)} ${floor} Z`;

    chart.append(svgNode("path", {
      d: areaD,
      fill: `url(#${gradId})`,
      class: "age-area",
    }));

    let pathLength = 0;
    for (let i = 1; i < points.length; i++) {
      pathLength += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    }
    const linePath = svgNode("path", {
      d: lineD,
      class: "age-line",
      style: `--age-len: ${Math.ceil(pathLength + 4)}`,
    });
    chart.append(linePath);

    // Minimal floating tooltip inside .age-chart
    let tip = target.querySelector(".age-tooltip");
    if (!tip) {
      tip = document.createElement("div");
      tip.className = "age-tooltip";
      tip.hidden = true;
    }

    const showTip = (p) => {
      tip.textContent = `${bandText(p.entry)}: ${formatCount(p.entry.total)} open`;
      tip.hidden = false;
      const pctX = (p.x / width) * 100;
      const pctY = (p.y / height) * 100;
      tip.style.left = `clamp(48px, ${pctX.toFixed(1)}%, calc(100% - 48px))`;
      tip.style.top = `${Math.max(8, pctY - 12).toFixed(1)}%`;
    };
    const hideTip = () => {
      tip.hidden = true;
    };

    for (const p of points) {
      const isSelected = p.entry.band === selected;
      const g = svgNode("g", {
        class: "age-node" + (isSelected ? " is-selected" : ""),
        tabindex: "0",
        role: "button",
        "aria-pressed": String(isSelected),
        "aria-label": bandText(p.entry) + ": " + formatCount(p.entry.total) + " open cases",
      });

      const dot = svgNode("circle", {
        cx: p.x.toFixed(1),
        cy: p.y.toFixed(1),
        r: isSelected ? "4.5" : "3.5",
        class: "age-point",
      });

      const hit = svgNode("circle", {
        cx: p.x.toFixed(1),
        cy: p.y.toFixed(1),
        r: "16",
        class: "age-hit",
      });

      const countLabel = svgNode("text", {
        x: p.x.toFixed(1),
        y: Math.max(12, p.y - 10).toFixed(1),
        "text-anchor": "middle",
        class: "age-count",
      }, formatCount(p.entry.total));

      const axisLabel = svgNode("text", {
        x: p.x.toFixed(1),
        y: String(floor + 19),
        "text-anchor": "middle",
        class: "age-axis",
      }, bandText(p.entry));

      g.append(countLabel, dot, hit, axisLabel);
      g.addEventListener("click", () => onPick(p.entry.band));
      g.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onPick(p.entry.band);
        }
      });
      g.addEventListener("mouseenter", () => showTip(p));
      g.addEventListener("mouseleave", hideTip);
      g.addEventListener("focus", () => showTip(p));
      g.addEventListener("blur", hideTip);

      chart.append(g);
    }

    target.replaceChildren(chart, tip);
  };

  draw(true);

  if (typeof ResizeObserver !== "undefined") {
    if (target._ageObserver) target._ageObserver.disconnect();
    let lastW = target.clientWidth;
    const ro = new ResizeObserver(() => {
      const nextW = target.clientWidth;
      if (nextW > 0 && Math.abs(nextW - lastW) > 8) {
        const firstVisible = lastW === 0;
        lastW = nextW;
        draw(firstVisible);
      }
    });
    ro.observe(target);
    target._ageObserver = ro;
  }
}

function bandText(entry) {
  return entry.label || entry.band;
}

export function renderDays(target, entries, {selected = "", measure = "open", onPick}) {
  if (!entries.length) {
    empty(target, "No readable dates in this view.");
    return;
  }
  const width = 900;
  const height = 178;
  const left = 46;
  const right = 14;
  const top = 16;
  const floor = 138;
  const first = Date.parse(entries[0].day + "T00:00:00Z");
  const last = Date.parse(entries[entries.length - 1].day + "T00:00:00Z");
  const span = Math.max(1, Math.round((last - first) / 86400000) + 1);
  const slot = (width - left - right) / span;
  const max = Math.max(1, ...entries.map(entry => entry[measure]));
  const chart = svgNode("svg", {
    viewBox: "0 0 " + width + " " + height,
    role: "group",
    "aria-label": "Requests by day. Click a day to filter.",
  });

  for (let tick = 0; tick <= 3; tick++) {
    const y = floor - (floor - top) * tick / 3;
    chart.append(
      svgNode("line", {x1: left, x2: width - right, y1: y, y2: y, class: "day-guide"}),
      svgNode("text", {x: left - 8, y: y + 4, "text-anchor": "end", class: "day-axis"},
        formatCount(Math.round(max * tick / 3))),
    );
  }

  const step = Math.max(1, Math.ceil(span / 10));
  const labelled = new Set(entries.length <= 12
    ? entries.map(entry => entry.day)
    : entries.filter((entry, index) => index % Math.max(1, Math.ceil(entries.length / 10)) === 0)
      .map(entry => entry.day));
  labelled.add(entries[entries.length - 1].day);

  entries.forEach(entry => {
    const index = Math.round((Date.parse(entry.day + "T00:00:00Z") - first) / 86400000);
    const x = left + index * slot + slot / 2;
    const barWidth = Math.max(4, Math.min(slot * 0.62, 44));
    const value = entry[measure];
    const barHeight = Math.max(2, (floor - top) * value / max);
    const bar = svgNode("rect", {
      x: (x - barWidth / 2).toFixed(1),
      y: (floor - barHeight).toFixed(1),
      width: barWidth.toFixed(1),
      height: barHeight.toFixed(1),
      rx: 2,
      class: "day-bar" + (entry.day === selected ? " is-selected" : ""),
      tabindex: "0",
      role: "button",
      "aria-label": formatDay(Date.parse(entry.day + "T00:00:00Z")) + ": " + formatCount(value) + " " + measure,
    });
    bar.append(svgNode("title", {}, formatDay(Date.parse(entry.day + "T00:00:00Z")) + ": " + formatCount(value)));
    bar.addEventListener("click", () => onPick(entry.day));
    bar.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onPick(entry.day);
      }
    });
    chart.append(bar);

    if (labelled.has(entry.day) || index === span - 1) {
      chart.append(svgNode("text", {
        x, y: floor + 22, "text-anchor": "middle", class: "day-axis",
      }, formatDay(Date.parse(entry.day + "T00:00:00Z")).replace(", 2026", "")));
    }
  });

  chart.append(svgNode("text", {
    x: left, y: height - 3, class: "day-axis",
  }, entries.length + (entries.length === 1 ? " day" : " days") + " with rows"));
  void step;
  target.replaceChildren(chart);
}
