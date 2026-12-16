// Counts for the page. The same functions feed the CSV view and the SQL check.
import {dayKey, hoursToClose, isOpen, median, formatDays} from "./normalize.js";
import {triageCases} from "./triage.js";

export const AGE_BANDS = [
  {id: "0-2", label: "0–2 days"},
  {id: "3-7", label: "3–7 days"},
  {id: "8-30", label: "8–30 days"},
  {id: "30+", label: "Over 30 days"},
];

export function bandForDays(days) {
  if (days <= 2) return "0-2";
  if (days <= 7) return "3-7";
  if (days <= 30) return "8-30";
  return "30+";
}

/** The newest row in the file is the snapshot time. No invented "today". */
export function ageReference(cases) {
  let newest = null;
  for (const item of cases) {
    if (item.opened !== null && item.opened !== undefined && (newest === null || item.opened > newest)) {
      newest = item.opened;
    }
  }
  return newest;
}

export function ageDays(item, asOf) {
  if (!asOf || item.opened === null || item.opened === undefined) return null;
  return Math.max(0, (asOf - item.opened) / 86400000);
}

export const EMPTY_FILTER = {
  borough: "", problem: "", status: "all", q: "", age: "", owner: "", due: "", closedDay: "",
  priority: "",
};

export function cleanFilter(filter = {}) {
  const age = AGE_BANDS.some(band => band.id === filter.age) ? filter.age : "";
  return {
    borough: filter.borough || "",
    problem: filter.problem || "",
    status: filter.status === "open" || filter.status === "closed" ? filter.status : "all",
    q: String(filter.q || "").trim(),
    age,
    owner: filter.owner || "",
    due: filter.due === "past" ? "past" : "",
    closedDay: /^\d{4}-\d{2}-\d{2}$/.test(filter.closedDay || "") ? filter.closedDay : "",
    priority: ["High", "Medium", "Low"].includes(filter.priority) ? filter.priority : "",
  };
}

export function filterCases(cases, filter = {}, options = {}) {
  const active = cleanFilter(filter);
  const asOf = options.asOf === undefined ? ageReference(cases) : options.asOf;
  const needle = active.q.toLowerCase();
  const priorityMap = active.priority ? triageCases(cases, asOf) : null;
  return cases.filter(item => {
    if (active.priority) {
      const entry = priorityMap.get(item.key);
      if (!entry || entry.priority !== active.priority) return false;
    }
    if (active.borough && item.borough !== active.borough) return false;
    if (active.problem && item.problem !== active.problem) return false;
    if (active.status === "open" && !isOpen(item)) return false;
    if (active.status === "closed" && isOpen(item)) return false;
    if (active.closedDay && (!item.closed || dayKey(item.closed) !== active.closedDay)) return false;
    if (active.age) {
      const days = ageDays(item, asOf);
      if (!isOpen(item) || days === null || bandForDays(days) !== active.age) return false;
    }
    if (active.owner === "none") {
      if (!isOpen(item) || item.owner) return false;
    }
    if (active.due === "past") {
      if (!item.owner || item.state === "closed") return false;
    }
    if (needle) {
      const haystack = [item.key, item.problem, item.agency, item.borough, item.title]
        .join(" ").toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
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

export function buildSummary(cases, filter = {}, options = {}) {
  const active = cleanFilter(filter);
  const asOf = options.asOf === undefined ? ageReference(cases) : options.asOf;
  const rows = filterCases(cases, active, {asOf});
  const total = rows.length;
  let open = 0;
  let closedOnReference = 0;
  const referenceDay = dayKey(asOf);
  const closeHours = [];
  const openAges = [];
  const boroughs = new Map();
  const problems = new Map();
  const days = new Map();
  const trends = new Map();
  const ageCounts = new Map(AGE_BANDS.map(band => [band.id, 0]));

  for (const item of rows) {
    const itemOpen = isOpen(item);
    if (itemOpen) open++;
    const hours = hoursToClose(item);
    if (hours !== null) closeHours.push(hours);
    if (referenceDay && item.closed && dayKey(item.closed) === referenceDay) closedOnReference++;
    if (itemOpen) {
      const days = ageDays(item, asOf);
      if (days !== null) {
        openAges.push(days);
        const band = bandForDays(days);
        ageCounts.set(band, (ageCounts.get(band) || 0) + 1);
      }
    }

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
      const trend = trends.get(day) || {day, created: 0, resolved: 0};
      trend.created++;
      trends.set(day, trend);
    }
    const closedDay = dayKey(item.closed);
    if (closedDay) {
      const trend = trends.get(closedDay) || {day: closedDay, created: 0, resolved: 0};
      trend.resolved++;
      trends.set(closedDay, trend);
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

  const triageEntries = asOf ? triageCases(rows, asOf) : new Map();
  let pastDueCount = 0;
  for (const item of rows) {
    if (!isOpen(item)) continue;
    const entry = triageEntries.get(item.key);
    if (entry && entry.due !== null && entry.due < asOf) pastDueCount++;
  }

  const byAge = AGE_BANDS.map(band => ({
    band: band.id,
    label: band.label,
    total: ageCounts.get(band.id) || 0,
  }));

  return {
    source: "sample",
    filter: active,
    asOf: asOf === null ? null : new Date(asOf).toISOString(),
    referenceDay,
    totals: {total, open, closed: total - open, medianCloseHours: median(closeHours)},
    insights: {
      open,
      closedOnReference,
      medianAgeDays: median(openAges),
      pastDue: asOf ? pastDueCount : null,
      noOwner: null,
    },
    byBorough,
    byProblem,
    byAge,
    byDay: [...days.values()].sort((left, right) => left.day.localeCompare(right.day)),
    byTrend: [...trends.values()].sort((left, right) => left.day.localeCompare(right.day)),
  };
}

/** The one-line answer. Always computed from the current summary and filter. */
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

  if (active.owner === "none") {
    return {
      eyebrow: "No owner · " + number(total) + " cases",
      lead: number(total) + " open cases have no owner.",
      detail: "Take one at the desk to set an owner and a due date.",
    };
  }

  if (active.due === "past") {
    return {
      eyebrow: "Past due · " + number(total) + " cases",
      lead: number(total) + " open cases are past their due date.",
      detail: "These are the first rows in the work queue.",
    };
  }

  if (active.age) {
    const band = summary.byAge.find(entry => entry.band === active.age);
    return {
      eyebrow: "Age band · " + number(total) + " cases",
      lead: number(total) + " open cases are " + (band ? band.label.toLowerCase() : "in this band") + " old.",
      detail: "Ages run to " + (summary.referenceDay || "the newest row") + ".",
    };
  }

  if (active.q) {
    return {
      eyebrow: "Search · " + number(total) + " rows",
      lead: number(total) + " rows match “" + active.q + "”.",
      detail: "Search reads the key, problem, agency and borough.",
    };
  }

  if (active.closedDay) {
    return {
      eyebrow: "Closed " + active.closedDay + " · " + number(total) + " rows",
      lead: number(total) + " requests closed on " + active.closedDay + ".",
      detail: "This is the last day in the current file.",
    };
  }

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
    eyebrow: "City overview · " + number(total) + " rows",
    lead: leader.borough + " has the most " + noun + " requests — " + number(focus) + ".",
    detail: "That is " + percent + "% of the " + number(cityFocus) + " " + noun +
      " requests in this view." +
      (leader.topProblem ? " " + leader.topProblem + " is its largest group." : ""),
  };
}

/** A plain description of the filters, used in the toolbar and drill heading. */
export function describeFilter(filter = {}, total = 0) {
  const active = cleanFilter(filter);
  const parts = [active.borough || "All boroughs"];
  if (active.problem) parts.push(active.problem);
  parts.push(active.status === "open" ? "open only" : active.status === "closed" ? "closed only" : "open and closed");
  if (active.q) parts.push("“" + active.q + "”");
  if (active.age) parts.push(active.age + " days");
  if (active.owner === "none") parts.push("no owner");
  if (active.due === "past") parts.push("past due");
  if (active.closedDay) parts.push("closed " + active.closedDay);
  return parts.join(" · ") + " · " + Number(total || 0).toLocaleString("en-US") + " rows";
}

/** Owner roll-up for the supervisor view. */
export function ownerRows(cases, queue = [], asOf = null) {
  const reference = asOf === null ? (cases.length ? Math.max(...cases.map(item => item.opened || 0)) : null) : asOf;
  const ownerByKey = new Map(queue.map(row => [row.key, (row.owner || "").trim()]));
  const groups = new Map();
  for (const item of cases) {
    if (!isOpen(item)) continue;
    const owner = ownerByKey.get(item.key) || "No owner";
    const name = owner === "" ? "No owner" : owner;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(item);
  }
  const rows = [...groups.entries()].map(([owner, items]) => {
    const pastDue = items.filter(item => {
      const row = queue.find(entry => entry.key === item.key);
      return row ? Boolean(row.pastDue) : false;
    }).length;
    const ages = items.map(item => (reference && item.opened ? (reference - item.opened) / 86400000 : 0));
    const medianAge = ages.length ? median(ages) : 0;
    const oldest = items.reduce((min, item) => {
      if (!item.opened) return min;
      return min === null || item.opened < min ? item.opened : min;
    }, null);
    const oldestDays = oldest && reference ? Math.max(0, Math.round((reference - oldest) / 86400000)) : 0;
    return {owner, open: items.length, pastDue, medianAge, oldestDays};
  });
  rows.sort((left, right) => {
    if (left.owner === "No owner" && right.owner !== "No owner") return -1;
    if (right.owner === "No owner" && left.owner !== "No owner") return 1;
    return right.pastDue - left.pastDue || right.open - left.open;
  });
  return rows;
}
