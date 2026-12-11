import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { ageReference } from "../summary.js";
import { readRequests } from "../csv.js";
import { normalizeCase } from "../normalize.js";
import { ruleFor, repeatGroups } from "../triage.js";

const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const geo = fs.readFileSync(new URL("../map/geospatial.js", import.meta.url), "utf8");

test("demo: basemap no longer uses blocked OSM tiles and fails soft", () => {
  assert.equal(geo.includes("tile.openstreetmap.org"), false);
  assert.match(geo, /basemaps\.cartocdn\.com/);
  assert.match(geo, /Basemap unavailable\. The areas below are drawn from the case data\./);
  assert.match(geo, /3000/);
});

test("demo: submit page has an area list fallback", () => {
  assert.match(html, /Or pick an area if the map does not load\./);
  assert.match(html, /id="submit-areas"/);
  assert.match(html, /id="submit-area-list"/);
});

test("demo: repeat window anchors to the newest case day", () => {
  const csv = fs.readFileSync(new URL("../data/requests.csv", import.meta.url), "utf8");
  const cases = readRequests(csv).map(row => normalizeCase(row, "sample"));
  const asOf = ageReference(cases);
  assert.equal(new Date(asOf).toISOString().slice(0, 10), "2026-08-30");
  const groups = repeatGroups(cases, asOf);
  assert.ok(groups.length > 0);
});

test("demo: due days come from the problem type", () => {
  assert.equal(ruleFor("Water Leak").days, 3);
  assert.equal(ruleFor("Heat").days, 1);
  assert.equal(ruleFor("Pothole").days, 5);
  assert.equal(ruleFor("Street Light").days, 7);
  assert.equal(ruleFor("Noise").days, 14);
  assert.equal(ruleFor("Other").days, 30);
});
