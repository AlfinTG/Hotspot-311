// PART B: each page has an address and the filters travel with it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {PAGES, PAGE_LABELS, parseHash, hashFor} from "../router.js";

const here = path.dirname(fileURLToPath(import.meta.url));

test("PART B every page has an address", () => {
  assert.deepEqual(PAGES, ["home", "overview", "cases", "queue", "map", "reports", "workforce", "submit", "track", "about"]);
  for (const page of PAGES) assert.ok(PAGE_LABELS[page]);
  assert.equal(parseHash("#/queue").page, "queue");
  assert.equal(parseHash("#/workforce").page, "workforce");
  assert.equal(parseHash("#/track").page, "track");
  assert.equal(parseHash("#/about").page, "about");
  assert.equal(parseHash("").page, "home");
  assert.equal(parseHash("#/nope").page, "overview");
});

test("PART B a copied address opens the page with its filters", () => {
  const route = parseHash("#/cases?ward=Ward%204&status=Open&priority=High&type=Water%20Leak");
  assert.equal(route.page, "cases");
  assert.equal(route.filter.borough, "Ward 4");
  assert.equal(route.filter.status, "open");
  assert.equal(route.filter.priority, "High");
  assert.equal(route.filter.problem, "Water Leak");
});

test("PART B the address is built from the page and the filters", () => {
  const hash = hashFor("cases", {borough: "Ward 4", status: "open", priority: "High"});
  assert.ok(hash.startsWith("#/cases?"));
  const route = parseHash(hash);
  assert.equal(route.page, "cases");
  assert.equal(route.filter.borough, "Ward 4");
  assert.equal(route.filter.status, "open");
  assert.equal(route.filter.priority, "High");
  assert.equal(hashFor("queue", {}), "#/queue");
  assert.equal(hashFor("nope", {}), "#/overview");
  assert.equal(parseHash("#/map?q=leak").filter.q, "leak");
});

test("PART B every page has a view and rail links match navbar", async () => {
  const page = await fs.readFile(path.resolve(here, "../index.html"), "utf8");
  for (const id of PAGES) assert.ok(page.includes('id="view-' + id + '"'), "the page has " + id);
  for (const name of ["cases", "queue", "map", "reports", "workforce", "submit", "track", "about"]) {
    assert.ok(page.includes('data-page="' + name + '"'), "the rail has " + name);
  }
  assert.ok(!page.includes('data-page="home"'), "home is not in the rail");
  assert.ok(!page.includes('data-page="overview"'), "overview is not in the rail");
  assert.ok(page.includes("id=\"cases-body\""));
  assert.ok(page.includes("id=\"queue-page-body\""));
  assert.ok(page.includes("id=\"map-numbers-list\""));
  assert.ok(page.includes("id=\"print-report\""));
});
