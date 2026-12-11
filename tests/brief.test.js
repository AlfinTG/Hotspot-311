// ALF-21: the shift brief and the fixed bilingual dictionary.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {readRequests} from "../csv.js";
import {normalizeCase} from "../normalize.js";
import {buildSummary} from "../summary.js";
import {buildBrief} from "../brief.js";
import {readIndia} from "../india.js";
import {ENGLISH, englishFor} from "../i18n.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const csv = await fs.readFile(path.resolve(here, "../data/requests.csv"), "utf8");
const cases = readRequests(csv).map(row => normalizeCase(row, "sample"));
const summary = buildSummary(cases, {});
const brief = buildBrief({
  summary,
  cases,
  filter: {},
  now: new Date("2026-12-11T07:20:00Z"),
});

test("ALF-21 the brief uses the numbers on the screen", () => {
  assert.match(brief, /^Hotspot 311 — shift brief/);
  assert.match(brief, /Open cases: 257/);
  assert.match(brief, /Past due: not available \(desk offline\)/);
  assert.match(brief, /No owner: not available \(desk offline\)/);
  assert.match(brief, /Top wards: Queens 98, Brooklyn 91/);
  assert.match(brief, /Top types: Overgrown Tree\/Branches 36, For Hire Vehicle Complaint 34/);
  assert.match(brief, /Oldest open cases:/);
  const numbered = brief.split("\n").filter(line => /^\d\. /.test(line));
  assert.equal(numbered.length, 3);
  assert.match(numbered[0], /opened Aug 4, 2026/);
  assert.equal(/air quality|traffic|energy/i.test(brief), false, "no invented facts");
});

test("ALF-21 every Hindi and Marathi title has an English line", async () => {
  const text = await fs.readFile(path.resolve(here, "../data/requests-india.csv"), "utf8");
  const india = readIndia(text);
  const titled = india.filter(item => item.title);
  assert.ok(titled.length > 20);
  for (const item of titled) {
    assert.ok(ENGLISH[item.title], "dictionary has " + item.title);
    assert.ok(englishFor(item.title).length > 5);
  }
  assert.equal(englishFor("not in the dictionary"), "");
});
