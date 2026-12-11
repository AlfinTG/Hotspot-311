// ALF-22: the Indian sample is a labelled, fictional city.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {readIndia} from "../india.js";
import {buildSummary} from "../summary.js";
import {isOpen} from "../normalize.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = await fs.readFile(path.resolve(here, "../data/requests-india.csv"), "utf8");
const cases = readIndia(text);
const summary = buildSummary(cases, {});

test("ALF-22 the Indian sample has 400 rows, 12 wards and 6 types", () => {
  assert.equal(cases.length, 400);
  assert.equal(summary.byBorough.length, 12);
  assert.equal(summary.byProblem.length, 6);
  assert.deepEqual(
    summary.byProblem.map(entry => entry.problem).sort(),
    ["Drain Overflow", "Garbage", "Illegal Dumping", "Pothole", "Street Light", "Water Leak"],
  );
  for (const entry of summary.byBorough) {
    assert.match(entry.borough, /^Ward \d{1,2} - /);
  }
});

test("ALF-22 statuses and dates are real", () => {
  const statuses = new Set(cases.map(item => item.status));
  assert.ok(statuses.has("Open"));
  assert.ok(statuses.has("In Progress"));
  assert.ok(statuses.has("Closed"));
  const open = cases.filter(isOpen).length;
  assert.ok(open > 50 && open < 200, "a mix of open and closed rows");
  const newest = Math.max(...cases.map(item => item.opened));
  const oldest = Math.min(...cases.map(item => item.opened));
  assert.ok(newest - oldest <= 61 * 86400000, "dates span about 60 days");
  assert.equal(new Date(newest).toISOString().slice(0, 10), "2026-12-11");
});

test("ALF-22 some rows carry Hindi or Marathi case text", () => {
  const titled = cases.filter(item => item.title);
  assert.ok(titled.length >= 20, "enough rows to show the bilingual line");
  assert.ok(titled.some(item => /[\u0900-\u097F]/.test(item.title)), "Devanagari text is present");
  assert.ok(cases.some(item => item.title.includes("कचरा")), "Hindi garbage text");
  assert.ok(cases.some(item => item.title.includes("गटार")), "Marathi drain text");
});
