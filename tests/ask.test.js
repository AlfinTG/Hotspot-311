// ALF-23: the five fixed questions, answered by lookup.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {readRequests} from "../csv.js";
import {normalizeCase} from "../normalize.js";
import {buildSummary} from "../summary.js";
import {ASK_EXAMPLES, answerQuestion} from "../ask.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const csv = await fs.readFile(path.resolve(here, "../data/requests.csv"), "utf8");
const cases = readRequests(csv).map(row => normalizeCase(row, "sample"));
const summary = buildSummary(cases, {});
const ask = question => answerQuestion({cases, summary, question});

test("ALF-23 question 1: the ward with the most open cases", () => {
  const answer = ask("Which ward has the most open cases?");
  assert.equal(answer.matched, true);
  assert.match(answer.lead, /^Queens has the most open cases — 98\.$/);
  assert.deepEqual(answer.rows, {borough: "Queens", status: "open"});
});

test("ALF-23 question 2: past due, honest when the desk is offline", () => {
  const offline = ask("How many cases are past due?");
  assert.equal(offline.matched, true);
  assert.match(offline.lead, /desk is offline/);
  assert.equal(offline.rows, null);

  const online = answerQuestion({
    cases,
    summary: {...summary, insights: {...summary.insights, pastDue: 12}},
    question: "How many cases are past due?",
  });
  assert.equal(online.lead, "12 open cases are past due.");
  assert.deepEqual(online.rows, {status: "open", due: "past"});
});

test("ALF-23 question 3: the median age of open cases", () => {
  const answer = ask("What is the median age of open cases?");
  assert.equal(answer.matched, true);
  assert.match(answer.lead, /^The median age of open cases is 17\.8 days\.$/);
  assert.deepEqual(answer.rows, {status: "open"});
});

test("ALF-23 question 4: the complaint type that repeats the most", () => {
  const answer = ask("Which complaint type repeats the most?");
  assert.equal(answer.matched, true);
  assert.match(answer.lead, /repeats the most — \d+ cases in .+ in 30 days\.$/);
  assert.ok(answer.rows.problem && answer.rows.borough);
});

test("ALF-23 question 5: cases closed today", () => {
  const answer = ask("How many cases were closed today?");
  assert.equal(answer.matched, true);
  assert.match(answer.lead, /^1,834 cases were closed on 2026-08-30\.$/);
  assert.deepEqual(answer.rows, {status: "closed", closedDay: "2026-08-30"});
});

test("ALF-23 an unknown question lists the five it can answer", () => {
  const answer = ask("What is the weather in Mumbai?");
  assert.equal(answer.matched, false);
  assert.equal(answer.lead, "I can answer these five questions.");
  for (const example of ASK_EXAMPLES) assert.ok(answer.detail.includes(example));
  assert.equal(answer.rows, null);
});
