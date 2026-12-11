// Counts for the page, computed the same way in the browser and checked against SQL.
import {dayKey, hoursToClose, isOpen, median, formatDays} from "./normalize.js";

export const EMPTY_FILTER = {borough: "", problem: "", status: "all", day: ""};

export function cleanFilter(filter = {}) {
  return {
    borough: filter.borough || "",
    problem: filter.problem || "",
    status: filter.status === "open" || filter.status === "closed" ? filter.status : "all",
    day: filter.day || "",
  };
}

export function filterCases(cases, filter = {}) {
  const {borough, problem, status, day} = cleanFilter(filter);
  return cases.filter(item => {
    if (borough && item.borough !== borough) return false;
    if (problem && item.problem !== problem) return false;
    if (status === "open" && !isOpen(item)) return false;
    if (status === "closed" && isOpen(item)) return false;
    if (day && dayKey(item.opened) !== day) return false;
    return true;
  });
}

function topOf(map) {
  let best = null;
  for (const [name, count] of map) {
    if (!best || count > best.count || (count === best.count && name.localeCompare(best.name) < 0)) {
      best = {name, count};
    }
  }
  return best;
}

function rank(rows, nameKey) {
  return rows.sort((left, right) => {
    if (left[nameKey] === "Unknown" && right[nameKey] !== "Unknown") return 1;
    if (right[nameKey] === "Unknown" && left[nameKey] !== "Unknown") return -1;
    return right.open - left.open || right.total - left.total ||
      String(left[nameKey]).localeCompare(String(right[nameKey]));
  });
}

export function buildSummary(cases, filter = {}) {
  const active = cleanFilter(filter);
  const rows = filterCases(cases, active);
  const total = rows.length;
  let open = 0;
  const closeHours = [];
  const boroughs = new Map();
  const problems = new Map();
  const days = new Map();

  for (const item of rows) {
    const itemOpen = isOpen(item);
    if (itemOpen) open++;
    const hours = hoursToClose(item);
    if (hours !== null) closeHours.push(hours);

    const borough = boroughs.get(item.borough) || {
      borough: item.borough, total: 0, open: 0, closed: 0, problems: new Map(),
    };
    borough.total++;
    if (itemOpen) borough.open++; else borough.closed++;
    borough.problems.set(item.problem, (borough.problems.get(item.problem) || 0) + 1);
    boroughs.set(item.borough, borough);

    const problem = problems.get(item.problem) || {problem: item.problem, total: 0, open: 0, closed: 0};
    problem.total++;
    if (itemOpen) problem.open++; else problem.closed++;
    problems.set(item.problem, problem);

    const day = dayKey(item.opened);
    if (day) {
      const bucket = days.get(day) || {day, total: 0, open: 0};
      bucket.total++;
      if (itemOpen) bucket.open++;
      days.set(day, bucket);
    }
  }

  const share = (count) => (total ? count / total : 0);

  const byBorough = rank([...boroughs.values()].map(entry => {
    const top = topOf(entry.problems);
    return {
      borough: entry.borough,
      total: entry.total,
      open: entry.open,
      closed: entry.closed,
      share: share(entry.total),
      topProblem: top ? top.name : "",
      topProblemCount: top ? top.count : 0,
    };
  }), "borough");

  const byProblem = rank([...problems.values()].map(entry => ({
    problem: entry.problem,
    total: entry.total,
    open: entry.open,
    closed: entry.closed,
    share: share(entry.total),
  })), "problem");

  const byDay = [...days.values()].sort((left, right) => left.day.localeCompare(right.day));

  return {
    source: "sample",
    filter: active,
    totals: {total, open, closed: total - open, medianCloseHours: median(closeHours)},
    byBorough,
    byProblem,
    byDay,
  };
}

/** The answer line. Always computed from the current summary and filter. */
export function answerFor(summary, filter = {}) {
  const active = cleanFilter(filter);
  const {total, open, closed, medianCloseHours} = summary.totals;
  const closedView = active.status === "closed";
  const noun = closedView ? "closed" : "open";
  const number = (value) => Number(value || 0).toLocaleString("en-US");

  if (!total) {
    return {
      eyebrow: "No matching requests",
      lead: "No requests match these filters.",
      detail: "Clear a filter to see the city again.",
    };
  }

  const boroughRow = active.borough
    ? summary.byBorough.find(entry => entry.borough === active.borough)
    : null;

  if (active.borough && active.problem) {
    const focus = boroughRow ? boroughRow[closedView ? "closed" : "open"] : 0;
    const medianText = medianCloseHours === null
      ? "No closed rows in this view."
      : "Median time to close is " + formatDays(medianCloseHours) + ".";
    return {
      eyebrow: active.borough + " · " + active.problem + " · " + number(total) + " rows",
      lead: number(focus) + " " + active.problem + " requests in " + active.borough +
        " are " + noun + ".",
      detail: number(total) + " match in total. " + medianText,
    };
  }

  if (boroughRow) {
    const focus = boroughRow[closedView ? "closed" : "open"];
    const top = boroughRow.topProblem;
    return {
      eyebrow: active.borough + " · " + number(total) + " rows",
      lead: number(focus) + " " + noun + " requests in " + active.borough + ".",
      detail: top
        ? "The largest group is " + top + ", with " + number(boroughRow.topProblemCount) +
          " of " + number(total) + " rows here."
        : "There are no rows here.",
    };
  }

  const ranked = summary.byBorough.filter(entry => entry.borough !== "Unknown");
  const leader = ranked[0] || summary.byBorough[0];
  if (!leader) {
    return {
      eyebrow: "No matching requests",
      lead: "No requests match these filters.",
      detail: "Clear a filter to see the city again.",
    };
  }
  const cityFocus = closedView ? closed : open;
  const focus = leader[closedView ? "closed" : "open"];
  const percent = cityFocus ? Math.round(focus / cityFocus * 100) : 0;
  return {
    eyebrow: "Most " + noun + " · " + number(total) + " rows in this view",
    lead: leader.borough + " has the most " + noun + " requests — " + number(focus) + ".",
    detail: "That is " + percent + "% of the " + number(cityFocus) + " " + noun +
      " requests in this view." +
      (leader.topProblem ? " " + leader.topProblem + " is its largest group." : ""),
  };
}

/** A plain description of the filters, used above the answer line. */
export function describeFilter(filter = {}, total = 0) {
  const active = cleanFilter(filter);
  const parts = [];
  parts.push(active.borough || "All boroughs");
  if (active.problem) parts.push(active.problem);
  parts.push(active.status === "open" ? "open only" : active.status === "closed" ? "closed only" : "open and closed");
  if (active.day) parts.push("on " + active.day);
  return parts.join(" · ") + " · " + Number(total || 0).toLocaleString("en-US") + " rows";
}
