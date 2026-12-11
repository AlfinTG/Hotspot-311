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

/** Four age bands. Bar height is the true share of the largest band. */
export function renderAgeBands(target, entries, {selected = "", onPick}) {
  if (!entries.length) {
    empty(target, "No open cases in this view.");
    return;
  }
  const width = 420;
  const height = 190;
  const left = 8;
  const right = 8;
  const top = 28;
  const floor = 140;
  const gap = 18;
  const slot = (width - left - right - gap * (entries.length - 1)) / entries.length;
  const max = Math.max(1, ...entries.map(entry => entry.total));
  const chart = svgNode("svg", {
    viewBox: "0 0 " + width + " " + height,
    role: "group",
    "aria-label": "Open cases by age. Click a band to filter.",
  });

  entries.forEach((entry, index) => {
    const x = left + index * (slot + gap);
    const barHeight = Math.max(2, (floor - top) * entry.total / max);
    const bar = svgNode("rect", {
      x, y: floor - barHeight, width: slot, height: barHeight, rx: 3,
      class: "age-bar" + (entry.band === selected ? " is-selected" : ""),
      tabindex: "0", role: "button",
      "aria-label": bandText(entry) + ": " + formatCount(entry.total) + " open cases",
    });
    bar.append(svgNode("title", {}, bandText(entry) + ": " + formatCount(entry.total)));
    bar.addEventListener("click", () => onPick(entry.band));
    bar.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        onPick(entry.band);
      }
    });
    chart.append(
      bar,
      svgNode("text", {x, y: floor + 20, class: "age-axis"}, bandText(entry)),
      svgNode("text", {x, y: floor + 38, class: "age-count"}, formatCount(entry.total) + " open"),
    );
  });

  chart.append(svgNode("line", {
    x1: left, x2: width - right, y1: floor, y2: floor, class: "age-rule",
  }));
  target.replaceChildren(chart);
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
