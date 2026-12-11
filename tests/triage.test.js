// ALF-20: triage uses age, repeat count and a fixed type weight only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {normalizeCase, isOpen} from "../normalize.js";
import {priorityFor, repeatGroups, ruleFor, triageCases} from "../triage.js";
import {readIndia} from "../india.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const DAY = 86400000;
const asOf = Date.UTC(2026, 11, 11, 6, 0, 0);

function makeCase(key, problem, borough, daysAgo, closed = null) {
  return normalizeCase({
    id: key,
    created: new Date(asOf - daysAgo * DAY).toISOString(),
    closed: closed === null ? "" : new Date(closed).toISOString(),
    problem,
    borough,
    agency: "Test",
    status: closed === null ? "Open" : "Closed",
  });
}

test("ALF-20 type weights follow the fixed rules", () => {
  assert.equal(ruleFor("Drain Overflow").weight, 5);
  assert.equal(ruleFor("Water Leak").weight, 5);
  assert.equal(ruleFor("Garbage").weight, 3);
  assert.equal(ruleFor("Pothole").weight, 3);
  assert.equal(ruleFor("Street Light").weight, 2);
  assert.equal(ruleFor("Illegal Dumping").weight, 2);
  assert.equal(ruleFor("Drain Overflow").days, 2);
  assert.equal(ruleFor("Street Light").days, 7);
});

test("ALF-20 a 9 day old third water leak is High, with a plain reason", () => {
  const cases = [
    makeCase("a", "Water Leak", "Ward 4 - Patel Nagar", 25),
    makeCase("b", "Water Leak", "Ward 4 - Patel Nagar", 15),
    makeCase("c", "Water Leak", "Ward 4 - Patel Nagar", 9),
  ];
  const triage = triageCases(cases, asOf);
  const entry = triage.get("c");
  assert.equal(entry.repeat, 3);
  assert.equal(entry.priority, "High");
  assert.match(entry.reason, /^High: 9 days old, 3rd water leak in Ward 4 - Patel Nagar this month$/);
  assert.equal(entry.due, cases[2].opened + 3 * DAY);
});

test("ALF-20 a fresh garbage case is Low and a 40 day old street light is Medium", () => {
  const cases = [
    makeCase("g", "Garbage", "Ward 1 - Gandhi Nagar", 1),
    makeCase("s", "Street Light", "Ward 2 - Nehru Colony", 40),
  ];
  const triage = triageCases(cases, asOf);
  assert.equal(triage.get("g").priority, "Low");
  assert.equal(triage.get("s").priority, "Medium");
  assert.equal(priorityFor(10), "High");
  assert.equal(priorityFor(7), "Medium");
  assert.equal(priorityFor(6), "Low");
});

test("ALF-20 closed cases get no triage entry", () => {
  const cases = [makeCase("x", "Garbage", "Ward 1 - Gandhi Nagar", 3, asOf - DAY)];
  assert.equal(triageCases(cases, asOf).size, 0);
});

test("ALF-20 repeat view groups type and ward in the last 30 days", () => {
  const cases = [
    makeCase("1", "Garbage", "Ward 1 - Gandhi Nagar", 2),
    makeCase("2", "Garbage", "Ward 1 - Gandhi Nagar", 5),
    makeCase("3", "Garbage", "Ward 1 - Gandhi Nagar", 45),
    makeCase("4", "Pothole", "Ward 2 - Nehru Colony", 3),
  ];
  const groups = repeatGroups(cases, asOf);
  assert.equal(groups[0].problem, "Garbage");
  assert.equal(groups[0].total, 2, "the 45 day old case is outside the window");
  assert.equal(groups[0].open, 2);
  assert.equal(groups.length, 2);
});

test("ALF-20 every open Indian case gets a priority, a due date and a reason", async () => {
  const text = await fs.readFile(path.resolve(here, "../data/requests-india.csv"), "utf8");
  const cases = readIndia(text);
  const newest = Math.max(...cases.map(item => item.opened));
  const triage = triageCases(cases, newest);
  const open = cases.filter(isOpen);
  assert.equal(triage.size, open.length);
  for (const item of open) {
    const entry = triage.get(item.key);
    assert.ok(["High", "Medium", "Low"].includes(entry.priority));
    assert.ok(entry.due > item.opened);
    assert.match(entry.reason, /^(High|Medium|Low): \d+ days old, \d+(st|nd|rd|th) /);
  }
  assert.ok([...triage.values()].some(entry => entry.priority === "High"));
});
