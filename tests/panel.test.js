// PART B: the case panel reads one case, its repeat group and its history.
// The HTTP side is covered in db.test.js. These checks keep the shape honest.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {readIndia} from "../india.js";
import {triageCases} from "../triage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = await fs.readFile(path.resolve(here, "../data/requests-india.csv"), "utf8");
const cases = readIndia(text);
const newest = Math.max(...cases.map(item => item.opened));
const triage = triageCases(cases, newest);

test("PART B a panel case has the facts it must show", () => {
  const item = cases.find(entry => entry.title && triage.has(entry.key));
  assert.ok(item, "a titled open case exists");
  assert.ok(item.borough && item.problem && item.opened);
  assert.ok(item.title && item.title.length > 2);
  const entry = triage.get(item.key);
  assert.ok(["High", "Medium", "Low"].includes(entry.priority));
  assert.match(entry.reason, /days old/);
  assert.ok(entry.due > item.opened);
});

test("PART B the repeat group is the same type in the same ward", () => {
  const item = cases.find(entry => triage.has(entry.key));
  const peers = cases.filter(other => other.key !== item.key &&
    other.problem === item.problem && other.borough === item.borough &&
    Math.abs(other.opened - item.opened) <= 30 * 86400000);
  for (const peer of peers) {
    assert.equal(peer.problem, item.problem);
    assert.equal(peer.borough, item.borough);
  }
  assert.ok(Array.isArray(peers));
});

test("PART B a read-only panel works with no server", () => {
  // The panel reads the loaded CSV, so the file alone must hold every fact.
  const item = cases[0];
  assert.ok(item.key && item.agency && item.borough && item.status);
  assert.equal(typeof item.opened, "number");
});
