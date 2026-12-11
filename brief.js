// The shift brief uses only numbers already on the screen. No invented facts.
import {formatDay, isOpen} from "./normalize.js";
import {filterCases} from "./summary.js";

const number = value => Number(value || 0).toLocaleString("en-US");

export function buildBrief({summary, cases, filter, now = new Date()}) {
  const lines = [];
  const stamp = now.toISOString().slice(0, 16).replace("T", " ");
  lines.push("Hotspot 311 — shift brief");
  lines.push(stamp + " UTC");
  lines.push("");
  lines.push("Open cases: " + number(summary.totals.open));
  lines.push("Past due: " + (summary.insights.pastDue === null
    ? "not available (desk offline)"
    : number(summary.insights.pastDue)));
  lines.push("No owner: " + (summary.insights.noOwner === null
    ? "not available (desk offline)"
    : number(summary.insights.noOwner)));

  const wards = summary.byBorough.filter(entry => entry.borough !== "Unknown").slice(0, 2);
  lines.push("Top wards: " + (wards.length
    ? wards.map(entry => entry.borough + " " + number(entry.open)).join(", ")
    : "none"));

  const types = summary.byProblem.slice(0, 2);
  lines.push("Top types: " + (types.length
    ? types.map(entry => entry.problem + " " + number(entry.open)).join(", ")
    : "none"));

  const oldest = filterCases(cases, filter)
    .filter(isOpen)
    .sort((left, right) => (left.opened || 0) - (right.opened || 0))
    .slice(0, 3);
  lines.push("");
  lines.push("Oldest open cases:");
  if (!oldest.length) {
    lines.push("None in this view.");
  } else {
    oldest.forEach((item, index) => {
      lines.push((index + 1) + ". " + item.key + " · " + item.problem + " · " +
        item.borough + " · opened " + formatDay(item.opened));
    });
  }
  return lines.join("\n");
}
