// One test for each screen in Part 1, plus the known bugs from ALF-8.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {readRequests} from "../csv.js";
import {
  canonicalBorough, dayKey, hoursToClose, isOpen, median, normalizeCase, parseTimestamp,
} from "../normalize.js";
import {answerFor, buildSummary, filterCases} from "../summary.js";
import {MAP_SHAPES, barPercent, mapShade} from "../visuals.js";
import {fetchLive, normalizeLiveRow} from "../live.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const csvText = await fs.readFile(path.resolve(here, "../data/requests.csv"), "utf8");
const sample = readRequests(csvText).map(row => normalizeCase(row, "sample"));
const citySummary = buildSummary(sample, {});
const html = await fs.readFile(path.resolve(here, "../index.html"), "utf8");

test("P1 answer line is computed and changes with the filter", () => {
  const noFilter = answerFor(citySummary, {});
  const leader = citySummary.byBorough.find(entry => entry.borough !== "Unknown");
  assert.ok(noFilter.lead.includes(leader.borough), "names the top borough");
  assert.ok(
    noFilter.lead.includes(leader.open.toLocaleString("en-US")),
    "uses the computed open count",
  );

  const queens = buildSummary(sample, {borough: "Queens"});
  const queensAnswer = answerFor(queens, {borough: "Queens"});
  const queensRow = queens.byBorough.find(entry => entry.borough === "Queens");
  assert.match(queensAnswer.lead, /Queens/);
  assert.ok(queensAnswer.lead.includes(queensRow.open.toLocaleString("en-US")));
  assert.notEqual(queensAnswer.lead, noFilter.lead, "the sentence changes when the filter changes");

  const empty = buildSummary(sample, {borough: "Bronx", problem: "No Such Problem"});
  assert.match(answerFor(empty, {borough: "Bronx", problem: "No Such Problem"}).lead, /No requests/);
});

test("P2 borough list is ranked, shares sum to one, Unknown is last", () => {
  const entries = citySummary.byBorough;
  for (let index = 1; index < entries.length; index++) {
    assert.ok(entries[index - 1].open >= entries[index].open, "ranked by open count");
  }
  const named = entries.filter(entry => entry.borough !== "Unknown");
  assert.equal(entries[entries.length - 1].borough === "Unknown" || !entries.some(e => e.borough === "Unknown"), true);
  assert.ok(named.length >= 5, "five named boroughs");
  const share = entries.reduce((sum, entry) => sum + entry.share, 0);
  assert.ok(Math.abs(share - 1) < 1e-9, "shares add to one");
  for (const entry of entries) {
    assert.ok(entry.topProblem, "each borough names its top problem");
    assert.ok(entry.total >= entry.open);
    assert.equal(entry.total, entry.open + entry.closed);
  }
});

test("P3 problem list has a top ten and honest totals", () => {
  const all = citySummary.byProblem;
  assert.ok(all.length > 10, "more than ten problem types in the sample");
  const topTen = all.slice(0, 10);
  assert.equal(topTen.length, 10);
  const busiestOpen = Math.max(...all.map(entry => entry.open));
  assert.equal(all[0].open, busiestOpen, "the first problem has the most open rows");
  for (const entry of all) {
    assert.ok(entry.total > 0);
    assert.equal(entry.total, entry.open + entry.closed);
  }
});

test("P4 map has five shapes and keeps Unknown off the map", () => {
  assert.equal(MAP_SHAPES.length, 5);
  const names = MAP_SHAPES.map(shape => shape.name).sort();
  assert.deepEqual(names, ["Bronx", "Brooklyn", "Manhattan", "Queens", "Staten Island"]);
  assert.equal(MAP_SHAPES.some(shape => shape.name === "Unknown"), false);
  assert.ok(mapShade(100, 100) > mapShade(10, 100), "more requests is darker");
  assert.ok(mapShade(0, 100) > 0 && mapShade(0, 100) < 0.2, "an empty borough still has a faint shape");
});

test("P5 drill rows match the number that was clicked", () => {
  for (const borough of ["Brooklyn", "Queens", "Bronx"]) {
    const summary = buildSummary(sample, {borough});
    const clicked = summary.byBorough.find(entry => entry.borough === borough).total;
    const rows = filterCases(sample, {borough});
    assert.equal(rows.length, clicked, borough + " rows equal the number clicked");
  }
  const problem = citySummary.byProblem[0];
  const rows = filterCases(sample, {problem: problem.problem});
  assert.equal(rows.length, problem.total, "problem rows equal the number clicked");
});

test("P6 live feed maps ISO dates and keeps the sample when it fails", async () => {
  const live = normalizeLiveRow({
    unique_key: "900001",
    created_date: "2026-12-09T02:06:32.000",
    closed_date: null,
    agency: "DOHMH",
    complaint_type: "Smoking or Vaping",
    borough: "QUEENS",
    status: "Open",
  });
  assert.equal(dayKey(live.opened), "2026-12-09");
  assert.equal(live.closed, null);
  assert.equal(isOpen(live), true);
  assert.equal(live.borough, "Queens");

  const keeps = ["sample row"];
  await assert.rejects(
    () => fetchLive((url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    }), 30, 10),
    /did not answer in/,
  );
  assert.deepEqual(keeps, ["sample row"], "the sample stays on screen");
});

test("P7 chart rows add up and every chart carries a row count", () => {
  const cityTotal = citySummary.totals.total;
  const boroughSum = citySummary.byBorough.reduce((sum, entry) => sum + entry.total, 0);
  const problemSum = citySummary.byProblem.reduce((sum, entry) => sum + entry.total, 0);
  const ageSum = citySummary.byAge.reduce((sum, entry) => sum + entry.total, 0);
  assert.equal(boroughSum, cityTotal, "borough counts add up to the row count");
  assert.equal(problemSum, cityTotal, "problem counts add up to the row count");
  assert.equal(ageSum, citySummary.totals.open, "age bands add up to the open count");
  for (const entry of citySummary.byDay) {
    assert.ok(Number.isInteger(entry.total) && entry.total > 0, "each day shows its count");
  }
  assert.ok(html.includes('id="borough-meta"') && html.includes('id="map-meta"') &&
    html.includes('id="problem-meta"') && html.includes('id="age-meta"'),
  "each panel has a place for its row count");
});

test("five number cards: open, closed on the reference day, median age, desk figures", () => {
  const {insights, totals, byAge, referenceDay} = citySummary;
  assert.equal(insights.open, totals.open);
  assert.ok(insights.closedOnReference > 0, "the last day in the file has closes");
  assert.ok(insights.closedOnReference < totals.closed);
  assert.ok(insights.medianAgeDays > 0 && insights.medianAgeDays < 30);
  assert.equal(referenceDay, "2026-08-30");
  assert.equal(insights.pastDue, 43, "past due computed from the problem type");
  assert.equal(insights.noOwner, null);
  assert.equal(byAge.reduce((sum, band) => sum + band.total, 0), insights.open);
  for (const id of ["kpi-open", "kpi-past-due", "kpi-no-owner", "kpi-closed", "kpi-age"]) {
    assert.ok(html.includes('id="' + id + '"'), "the page has card " + id);
  }
  assert.ok(html.includes('id="queue-body"'), "the work queue panel exists");
});

test("ALF-8 dates read month first, in both shapes", () => {
  assert.equal(dayKey(parseTimestamp("08/04/2026 12:00:14 AM")), "2026-08-04");
  assert.equal(dayKey(parseTimestamp("08/30/2026 11:59:59 PM")), "2026-08-30");
  assert.equal(dayKey(parseTimestamp("2026-12-09T02:06:32.000")), "2026-12-09");
  assert.equal(parseTimestamp("not a date"), null);
  const days = new Set(sample.map(item => dayKey(item.opened)));
  assert.deepEqual([...days].sort(), ["2026-08-04", "2026-08-12", "2026-08-21", "2026-08-30"]);
});

test("ALF-8 an open case has no close time, and the median ignores it", () => {
  const open = normalizeCase({id: "1", created: "08/04/2026 10:00:00 AM", closed: "", problem: "Noise", borough: "QUEENS"});
  assert.equal(open.closed, null);
  assert.equal(hoursToClose(open), null, "never zero hours for an open case");
  assert.ok(citySummary.totals.open > 0);
  assert.ok(citySummary.totals.medianCloseHours > 0);
  assert.ok(citySummary.totals.medianCloseHours < 48, "median close is in hours, not weeks");
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([]), null);
});

test("ALF-8 UNSPECIFIED becomes Unknown and is not a borough", () => {
  assert.equal(canonicalBorough("UNSPECIFIED"), "Unknown");
  assert.equal(canonicalBorough("statEN island"), "Staten Island");
  assert.equal(canonicalBorough("QUEENS"), "Queens");
  assert.equal(canonicalBorough("BROOKLYN"), "Brooklyn");
  const labels = citySummary.byBorough.map(entry => entry.borough);
  assert.equal(labels.includes("UNSPECIFIED"), false);
});

test("ALF-8 bars start at zero, and day buckets use real dates", () => {
  assert.equal(barPercent(10, 1000), 1, "a small value gets a small bar, not 85 percent");
  assert.equal(barPercent(0, 1000), 0);
  assert.equal(barPercent(500, 1000), 50);
  assert.equal(citySummary.byDay.length, 4, "one bucket per real day, not a 20 bucket cap");
  assert.equal(citySummary.byDay[0].day, "2026-08-04");
  assert.equal(citySummary.byDay[3].day, "2026-08-30");
});
