// The ask box. Five fixed questions, answered by plain lookup. No model, no key.
import {repeatGroups} from "./triage.js";

export const ASK_EXAMPLES = [
  "Which ward has the most open cases?",
  "How many cases are past due?",
  "What is the median age of open cases?",
  "Which complaint type repeats the most?",
  "How many cases were closed today?",
];

const number = value => Number(value || 0).toLocaleString("en-US");

function answerWard(summary) {
  const ranked = summary.byBorough.filter(entry => entry.borough !== "Unknown");
  const lead = ranked[0] || summary.byBorough[0];
  if (!lead || !lead.open) {
    return {lead: "No ward has open cases in this view.", detail: "", rows: {status: "open"}};
  }
  return {
    lead: lead.borough + " has the most open cases — " + number(lead.open) + ".",
    detail: "That is the top ward by open cases in this view.",
    rows: {borough: lead.borough, status: "open"},
  };
}

function answerPastDue(summary) {
  if (summary.insights.pastDue === null || summary.insights.pastDue === undefined) {
    return {
      lead: "The desk is offline, so I cannot count past due cases.",
      detail: "Past due needs the database. The file alone has no due dates.",
      rows: null,
    };
  }
  return {
    lead: number(summary.insights.pastDue) + " open cases are past due.",
    detail: "A case is past due when its due date is before the newest row in the file.",
    rows: {status: "open", due: "past"},
  };
}

function answerMedianAge(summary) {
  const days = summary.insights.medianAgeDays;
  if (days === null || days === undefined) {
    return {lead: "There are no open cases in this view.", detail: "", rows: {status: "open"}};
  }
  const shown = days >= 10 ? Math.round(days) : Math.round(days * 10) / 10;
  return {
    lead: "The median age of open cases is " + shown + " days.",
    detail: "Half of the open cases are older, half are newer.",
    rows: {status: "open"},
  };
}

function answerRepeat(cases, summary) {
  const asOf = summary.asOf ? Date.parse(summary.asOf) : null;
  const groups = asOf ? repeatGroups(cases, asOf, {limit: 1}) : [];
  const top = groups[0];
  if (!top) {
    return {lead: "No complaint type repeats in the last 30 days.", detail: "", rows: null};
  }
  return {
    lead: top.problem + " repeats the most — " + number(top.total) + " cases in " +
      top.borough + " in 30 days.",
    detail: number(top.open) + " of those cases are still open.",
    rows: {problem: top.problem, borough: top.borough},
  };
}

function answerClosedToday(summary) {
  const day = summary.referenceDay || "the newest day";
  return {
    lead: number(summary.insights.closedOnReference) + " cases were closed on " + day + ".",
    detail: "That is the newest day in the loaded file.",
    rows: {status: "closed", closedDay: summary.referenceDay},
  };
}

export function answerQuestion({cases, summary, question}) {
  const text = String(question || "").toLowerCase();
  const has = (...words) => words.some(word => text.includes(word));

  if (has("past due", "overdue", "late")) return {matched: true, ...answerPastDue(summary)};
  if (has("median", "average age", "how old")) return {matched: true, ...answerMedianAge(summary)};
  if (has("repeat", "recurring", "again")) return {matched: true, ...answerRepeat(cases, summary)};
  if (has("closed today", "closed on", "closed this")) return {matched: true, ...answerClosedToday(summary)};
  if (has("ward", "borough", "most open", "most cases")) return {matched: true, ...answerWard(summary)};

  return {
    matched: false,
    lead: "I can answer these five questions.",
    detail: ASK_EXAMPLES.join(" · "),
    rows: null,
  };
}
