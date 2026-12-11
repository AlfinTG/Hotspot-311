// Auto-triage with no model and no API key. Three inputs only:
// age in days, repeat count in the same ward within 30 days, and a fixed type weight.
import {isOpen} from "./normalize.js";

const DAY = 86400000;

const RULES = [
  {test: /drain|sewer|नाला|गटार/i, weight: 5, days: 2, label: "drain overflow"},
  {test: /heat|heating/i, weight: 5, days: 1, label: "heat"},
  {test: /water|leak|पानी|पाणी/i, weight: 5, days: 3, label: "water leak"},
  {test: /garbage|trash|sanitation|कचरा/i, weight: 3, days: 2, label: "garbage"},
  {test: /pothole|street condition|road|सड़क|रस्त/i, weight: 3, days: 5, label: "pothole"},
  {test: /street light|lighting|स्ट्रीट लाइट/i, weight: 2, days: 7, label: "street light"},
  {test: /noise/i, weight: 2, days: 14, label: "noise"},
  {test: /dump|debris|कूड़ा/i, weight: 2, days: 5, label: "illegal dumping"},
];

export function ruleFor(problem) {
  const text = String(problem || "");
  return RULES.find(rule => rule.test.test(text)) ||
    {weight: 2, days: 30, label: text.toLowerCase() || "request"};
}

export function dueDaysForProblem(problem) {
  return ruleFor(problem).days;
}
export const dueDaysForType = dueDaysForProblem;
export function dueDays(problem) {
  return ruleFor(problem).days;
}
export function dueDateForType(problem, reported) {
  const days = dueDaysForProblem(problem);
  const stamp = typeof reported === "number" ? reported : Date.parse(reported);
  return Number.isFinite(stamp) ? stamp + days * 86400000 : null;
}

export function priorityFor(score) {
  if (score >= 10) return "High";
  if (score >= 7) return "Medium";
  return "Low";
}

export function ordinal(value) {
  const rest = value % 100;
  if (rest >= 11 && rest <= 13) return value + "th";
  return value + ({1: "st", 2: "nd", 3: "rd"}[value % 10] || "th");
}

/** One entry for each open case: score, priority, repeat count, due date and reason. */
export function triageCases(cases, asOf) {
  const groups = new Map();
  for (const item of cases) {
    if (item.opened === null || item.opened === undefined) continue;
    const key = item.problem + "|" + item.borough;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  for (const list of groups.values()) list.sort((left, right) => left.opened - right.opened);

  const repeat = new Map();
  for (const list of groups.values()) {
    let start = 0;
    for (let index = 0; index < list.length; index++) {
      while (list[index].opened - list[start].opened > 30 * DAY) start++;
      repeat.set(list[index].key, index - start + 1);
    }
  }

  const result = new Map();
  for (const item of cases) {
    if (!isOpen(item) || item.opened === null || item.opened === undefined) continue;
    const rule = ruleFor(item.problem);
    const age = Math.max(0, (asOf - item.opened) / DAY);
    const count = repeat.get(item.key) || 1;
    const score = Math.min(5, Math.floor(age / 3)) + Math.min(4, count - 1) + rule.weight;
    const priority = priorityFor(score);
    result.set(item.key, {
      score,
      priority,
      repeat: count,
      ageDays: age,
      weight: rule.weight,
      due: item.opened + rule.days * DAY,
      reason: priority + ": " + Math.floor(age) + " days old, " + ordinal(count) + " " +
        rule.label + " in " + item.borough + " this month",
    });
  }
  return result;
}

/** Cases of the same type in the same ward, in the last 30 days of the file. */
export function repeatGroups(cases, asOf, {days = 30, limit = 12} = {}) {
  const since = asOf - days * DAY;
  const groups = new Map();
  for (const item of cases) {
    if (item.opened === null || item.opened === undefined || item.opened < since) continue;
    const key = item.problem + "|" + item.borough;
    const entry = groups.get(key) || {problem: item.problem, borough: item.borough, total: 0, open: 0};
    entry.total++;
    if (isOpen(item)) entry.open++;
    groups.set(key, entry);
  }
  return [...groups.values()]
    .sort((left, right) => right.total - left.total || left.problem.localeCompare(right.problem))
    .slice(0, limit);
}

export { explainCase, explain } from "./explain.js";
