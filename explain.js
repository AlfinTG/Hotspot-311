// Plain-words explainer for one case. No model, no API key, no network.
import { ruleFor } from "./triage.js";
import { prettyName } from "./visuals.js";

const SMALL = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function numberWord(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  if (n >= 0 && n <= 10) return SMALL[n];
  return String(n);
}

function heavyWord(weight) {
  if (weight >= 5) return "heavy";
  if (weight >= 3) return "medium";
  return "light";
}

function problemLabel(problem) {
  const rule = ruleFor(problem);
  return rule.label || String(problem || "request").toLowerCase();
}

function plural(label) {
  return label.endsWith("s") ? label : label + "s";
}

export function explainCase(item, entry = null, third = null) {
  let asOf = null;
  let owner = null;
  let due = null;
  if (typeof third === "number") {
    asOf = third;
  } else if (third && typeof third === "object") {
    asOf = third.asOf != null ? third.asOf : asOf;
    owner = third.owner != null ? third.owner : owner;
    due = third.due != null ? third.due : due;
  }
  if (owner === null && item && item._owner !== undefined) owner = item._owner;
  if (owner === null && item && item.owner !== undefined) owner = item.owner;
  if (due === null && item && item._due !== undefined) due = item._due;
  if (due === null && item && item.due !== undefined) due = item.due;
  if (due === null && entry && entry.due != null) due = entry.due;

  const problem = prettyName(item?.problem || "request");
  const borough = item?.borough || "this area";
  const age = entry
    ? Math.floor(entry.ageDays)
    : (asOf && item?.opened ? Math.floor((asOf - item.opened) / 86400000) : null);
  const ageText = age === null ? "some time" : (age + " day" + (age === 1 ? "" : "s"));

  const what = "This is a " + problem.toLowerCase() + " case in " + borough + ". It has been open for " + ageText + ".";

  const rule = ruleFor(item?.problem);
  const label = problemLabel(item?.problem);
  const count = entry ? entry.repeat : 1;
  const repeatLine = count <= 1
    ? "Only this one was reported in " + borough + " this month, so it does not repeat."
    : numberWord(count).charAt(0).toUpperCase() + numberWord(count).slice(1) + " " + plural(label) +
      " were reported in " + borough + " this month, so this repeats.";
  const why = "It is " + (age === null ? "some time" : age) + " days old. " + repeatLine + " " +
    (rule.label || problem).charAt(0).toUpperCase() + (rule.label || problem).slice(1) + " cases count as a " + heavyWord(rule.weight) + " problem type.";

  const hasOwner = owner && String(owner).trim() && String(owner).toLowerCase() !== "unassigned";
  let ownerSentence;
  if (hasOwner) {
    ownerSentence = owner + " owns this case" + (due ? ", due " + String(due).slice(0, 10) : "") + ".";
  } else {
    ownerSentence = "Nobody owns this case yet.";
  }
  const closure = "Closure needs a proof note (a photo or what the crew did).";
  const next = ownerSentence + " " + closure;

  const lines = [what, why, next];
  lines.what = what;
  lines.why = why;
  lines.next = next;
  lines.who = ownerSentence;
  return lines;
}

export const explain = explainCase;
export default explainCase;
