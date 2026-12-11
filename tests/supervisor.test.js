import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {readRequests} from "../csv.js";
import {normalizeCase} from "../normalize.js";
import {buildSummary, ownerRows} from "../summary.js";
import {PAGES, PAGE_LABELS} from "../router.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const csvText = await fs.readFile(path.resolve(here, "../data/requests.csv"), "utf8");
const sample = readRequests(csvText).map(row => normalizeCase(row, "sample"));

test("supervisor owner rows add up to the open count", () => {
  const summary = buildSummary(sample, {});
  const rows = ownerRows(sample, [], summary.asOf ? Date.parse(summary.asOf) : null);
  const total = rows.reduce((sum, row) => sum + row.open, 0);
  assert.equal(total, summary.totals.open, "owner open counts add up to the open count");
});

test("supervisor shows a No owner row when cases have no owner", () => {
  const summary = buildSummary(sample, {});
  const rows = ownerRows(sample, [], summary.asOf ? Date.parse(summary.asOf) : null);
  const noOwner = rows.find(row => row.owner === "No owner");
  assert.ok(noOwner, "a No owner row exists");
  assert.equal(noOwner.open, summary.totals.open, "all sample cases have no owner");
});

test("supervisor page has an address and a rail link", () => {
  assert.ok(PAGES.includes("supervisor"), "supervisor is a page");
  assert.ok(PAGE_LABELS.supervisor, "supervisor has a label");
});

test("supervisor page exists in index.html", async () => {
  const html = await fs.readFile(path.resolve(here, "../index.html"), "utf8");
  assert.ok(html.includes('id="view-supervisor"'), "view exists");
  assert.ok(html.includes('data-page="supervisor"'), "rail link exists");
});
