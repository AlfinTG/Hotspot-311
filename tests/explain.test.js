import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {normalizeCase, isOpen} from "../normalize.js";
import {triageCases} from "../triage.js";
import {explainCase} from "../explain.js";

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

test("ALF-25 explainer gives three lines for a repeat-group case", () => {
  const cases = [
    makeCase("a", "Water Leak", "Ward 11", 53),
    makeCase("b", "Water Leak", "Ward 11", 20),
    makeCase("c", "Water Leak", "Ward 11", 5),
  ];
  const triage = triageCases(cases, asOf);
  const entry = triage.get("a");
  const lines = explainCase(cases[0], entry, asOf);
  assert.equal(Array.isArray(lines), true);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /water leak/i);
  assert.match(lines[0], /Ward 11/);
  assert.match(lines[1], /days old/);
  assert.match(lines[1], /this month/);
  assert.match(lines[1], /heavy problem type/);
  assert.match(lines[2], /Nobody owns this case yet/);
  assert.match(lines[2], /proof note/);
});

test("ALF-25 explainer gives three lines for a case with no owner", () => {
  const cases = [makeCase("x", "Garbage", "Ward 1", 2)];
  const triage = triageCases(cases, asOf);
  const entry = triage.get("x");
  const lines = explainCase(cases[0], entry, { owner: null, due: null });
  assert.equal(lines.length, 3);
  assert.match(lines[2], /Nobody owns this case yet/);
});

test("ALF-25 explainer names an owner and due date when given", () => {
  const cases = [makeCase("y", "Pothole", "Ward 2", 10)];
  const triage = triageCases(cases, asOf);
  const entry = triage.get("y");
  const lines = explainCase(cases[0], entry, { owner: "Field crew A", due: asOf });
  assert.match(lines[2], /Field crew A owns this case/);
  assert.match(lines[2], /proof note/);
});
