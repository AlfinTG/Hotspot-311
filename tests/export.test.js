// PART C: export the rows on screen with the source columns.
import test from "node:test";
import assert from "node:assert/strict";
import {normalizeCase} from "../normalize.js";
import {readRequests} from "../csv.js";
import {rowsToCsv, sourceDate} from "../export.js";
import {filterCases, buildSummary} from "../summary.js";

const sample = [
  normalizeCase({
    key: "1", created: "08/04/2026 12:00:14 AM", closed: "08/04/2026 03:30:00 PM",
    agency: "DOT", problem: "Pothole", borough: "QUEENS", status: "Closed",
  }, "sample"),
  normalizeCase({
    key: "2", created: "08/05/2026 11:05:00 PM", closed: "",
    agency: "DSNY", problem: "Garbage", borough: "BRONX", status: "Open",
  }, "sample"),
  normalizeCase({
    key: "3", created: "08/06/2026 09:00:00 AM", closed: "",
    agency: "DOT", problem: "Pothole", borough: "QUEENS", status: "Open",
  }, "sample"),
];

test("PART C export has the source columns and one row per case", () => {
  const csv = rowsToCsv(sample);
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines[0], "Unique Key,Created Date,Closed Date,Agency,Problem,Borough,Status");
  assert.equal(lines.length, 4);
  assert.equal(lines[1], "1,08/04/2026 12:00:14 AM,08/04/2026 03:30:00 PM,DOT,Pothole,Queens,Closed");
  assert.equal(lines[2], "2,08/05/2026 11:05:00 PM,,DSNY,Garbage,Bronx,Open");
});

test("PART C export follows the filter, so it matches the rows on screen", () => {
  const filter = {borough: "Queens", status: "open"};
  const rows = filterCases(sample, filter);
  const summary = buildSummary(sample, filter);
  assert.equal(rows.length, summary.totals.total);
  const lines = rowsToCsv(rows).trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[1].startsWith("3,"));
});

test("PART C export adds a Title column and quotes text with a comma", () => {
  const india = normalizeCase({
    key: "9", created: "10/12/2026 01:03:07 PM", closed: "",
    agency: "Nagar Municipal Corporation", problem: "Garbage",
    borough: "Ward 1 - Gandhi Nagar", status: "Open", title: "कचरा, उठाना बाकी है",
  }, "india");
  const csv = rowsToCsv([india]);
  assert.match(csv.split("\n")[0], /,Title$/);
  assert.match(csv, /"कचरा, उठाना बाकी है"/);
});

test("PART C source dates use the month-first shape", () => {
  assert.equal(sourceDate(Date.UTC(2026, 11, 11, 18, 5, 9)), "12/11/2026 06:05:09 PM");
  assert.equal(sourceDate(null), "");
});

test("PART C a real CSV round trip keeps the same keys", () => {
  const text = "Unique Key,Created Date,Closed Date,Agency,Problem,Borough,Status\n" +
    "7,08/04/2026 12:00:14 AM,,DOT,Pothole,QUEENS,Open\n";
  const rows = readRequests(text).map(row => normalizeCase(row, "sample"));
  const csv = rowsToCsv(rows);
  const again = readRequests(csv).map(row => normalizeCase(row, "sample"));
  assert.equal(again[0].key, rows[0].key);
  assert.equal(again[0].opened, rows[0].opened);
  assert.equal(again[0].borough, "Queens");
});
