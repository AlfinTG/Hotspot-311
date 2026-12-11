// Charts drawn by hand as plain SVG and HTML. Every bar starts at zero.
import {formatDay} from "./normalize.js";

const NS = "http://www.w3.org/2000/svg";
const countFormat = new Intl.NumberFormat("en-US");

export const formatCount = value => countFormat.format(value || 0);
export const formatShare = value => Math.round((value || 0) * 100) + "%";

/** Bars start at zero. The width is the true share of the largest bar. */
export function barPercent(value, max) {
  if (!(max > 0)) return 0;
  return value / max * 100;
}

/** Map shade: darker for more. A borough with no rows still shows a faint shape. */
export function mapShade(value, max) {
  if (!(value > 0) || !(max > 0)) return 0.06;
  return Math.max(0.14, value / max);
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

function rankRow({rank, name, label, value, max, share, note, selected, onPick}) {
  const item = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "rank-row" + (selected ? " is-selected" : "");
  button.setAttribute("aria-pressed", String(Boolean(selected)));
  button.title = label + ": " + formatCount(value) + " rows";

  const number = document.createElement("span");
  number.className = "rank-num";
  number.textContent = rank + ".";

  const nameLabel = document.createElement("span");
  nameLabel.className = "rank-name";
  nameLabel.textContent = label;

  const total = document.createElement("span");
  total.className = "rank-value";
  total.textContent = formatCount(value);

  const bar = document.createElement("span");
  bar.className = "rank-bar";
  const fill = document.createElement("span");
  fill.style.width = barPercent(value, max).toFixed(2) + "%";
  bar.append(fill);

  const meta = document.createElement("span");
  meta.className = "rank-meta";
  const shareText = document.createElement("span");
  shareText.textContent = share;
  const noteText = document.createElement("span");
  noteText.textContent = note || "";
  meta.append(shareText, noteText);

  button.append(number, nameLabel, total, bar, meta);
  button.addEventListener("click", () => onPick(name));
  item.append(button);
  return item;
}

function measureShare(entry, measure, measureTotal) {
  if (!measureTotal) return "0%";
  return formatShare(entry[measure] / measureTotal) + " of " + measure;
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
    name: entry.borough,
    label: entry.borough,
    value: entry[measure],
    max,
    share: measureShare(entry, measure, measureTotal),
    note: entry.topProblem
      ? prettyName(entry.topProblem) + " is largest (" + formatCount(entry.topProblemCount) + " rows)"
      : "",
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
    name: entry.problem,
    label: prettyName(entry.problem),
    value: entry[measure],
    max,
    share: measureShare(entry, measure, measureTotal),
    note: entry.total === entry[measure]
      ? formatCount(entry.total) + " rows"
      : formatCount(entry.total) + " rows in total",
    selected: entry.problem === selected,
    onPick,
  })));
}

export const MAP_SHAPES = [
  {
    name: "Bronx",
    path: "M188 20 L330 30 L368 78 L344 132 L268 138 L212 108 L186 62 Z",
    label: [270, 82],
  },
  {
    name: "Manhattan",
    path: "M156 118 L196 112 L210 214 L200 300 L170 316 L156 244 L148 168 Z",
    label: [179, 212],
  },
  {
    name: "Queens",
    path: "M252 148 L344 140 L396 190 L406 268 L360 304 L288 296 L256 232 Z",
    label: [330, 220],
  },
  {
    name: "Brooklyn",
    path: "M212 306 L352 300 L372 356 L306 392 L228 384 L196 344 Z",
    label: [286, 346],
  },
  {
    name: "Staten Island",
    path: "M70 322 L160 330 L172 378 L104 400 L58 372 Z",
    label: [110, 360],
  },
];

export function renderMap(target, entries, {selected = "", measure = "open", onPick}) {
  const byName = new Map(entries.map(entry => [entry.borough, entry]));
  const max = Math.max(1, ...MAP_SHAPES.map(shape => {
    const entry = byName.get(shape.name);
    return entry ? entry[measure] : 0;
  }));
  const width = 440;
  const height = 420;
  const chart = svgNode("svg", {
    viewBox: "0 0 " + width + " " + height,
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
      fill: "#0e6b58",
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

    const light = ratio > 0.55;
    const label = svgNode("text", {
      x: shape.label[0], y: shape.label[1],
      "text-anchor": "middle",
      class: "map-label" + (light ? " is-light" : ""),
    }, shape.name);
    const count = svgNode("text", {
      x: shape.label[0], y: shape.label[1] + 16,
      "text-anchor": "middle",
      class: "map-count" + (light ? " is-light" : ""),
    }, formatCount(value));
    chart.append(path, label, count);
  }
  target.replaceChildren(chart);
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
  target.replaceChildren(chart);
}
