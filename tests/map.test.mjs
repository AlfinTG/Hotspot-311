import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readRequests } from "../csv.js";
import { normalizeCase } from "../normalize.js";
import { buildSummary } from "../summary.js";
import { getCityProfile, padBounds, resolveCityByQuery } from "../map/cities.js";
import { NYC_BOROUGHS_GEOJSON } from "../map/nyc-boroughs.js";
import { rankAreas } from "../map/ranking.js";
import { buildZoneFeatures, classifyPriority, computeBounds, polygonCentroid } from "../map/zones.js";
import { buildDepartmentFeatures, buildComplaintPreview, classifyPrecision, extractComplaintFeatures, formatTimeSince, recommendDepartment } from "../map/intelligence.js";
import { normalizeLiveRow } from "../live.js";

test("M03/M04: NYC_BOROUGHS_GEOJSON has 5 valid closed WGS84 polygons", () => {
  assert.equal(NYC_BOROUGHS_GEOJSON.features.length, 5);
  for (const feature of NYC_BOROUGHS_GEOJSON.features) {
    assert.equal(feature.geometry.type, "Polygon");
    const ring = feature.geometry.coordinates[0];
    assert.ok(ring.length >= 4);
    assert.deepEqual(ring[0], ring[ring.length - 1], `${feature.properties.name} ring must close`);
    const bounds = computeBounds(feature.geometry);
    assert.ok(bounds[0][0] < -73.5 && bounds[1][0] > -74.5);
    assert.ok(bounds[0][1] > 40.4 && bounds[1][1] < 41.0);
    const centroid = polygonCentroid(feature.geometry);
    assert.ok(Number.isFinite(centroid[0]) && Number.isFinite(centroid[1]));
  }
});

test("M05: buildZoneFeatures reconciles zone counts with summary.byBorough", () => {
  const csv = fs.readFileSync(new URL("../data/requests.csv", import.meta.url), "utf8");
  const cases = readRequests(csv).map(r => normalizeCase(r, "sample"));
  const summary = buildSummary(cases);
  const city = getCityProfile("sample");
  const zones = buildZoneFeatures(city, summary, cases, "open");

  assert.equal(zones.features.length, 5);
  const sumOpen = zones.features.reduce((s, f) => s + f.properties.open, 0);
  const expectedKnownOpen = summary.byBorough
    .filter(b => b.borough !== "Unknown")
    .reduce((s, b) => s + b.open, 0);
  assert.equal(sumOpen, expectedKnownOpen);
});

test("M07/Sec17: extractComplaintFeatures never fabricates coordinates for borough-only data", () => {
  const csv = fs.readFileSync(new URL("../data/requests.csv", import.meta.url), "utf8");
  const cases = readRequests(csv).map(r => normalizeCase(r, "sample"));
  const result = extractComplaintFeatures(cases, Date.parse("2026-08-30T23:59:59Z"), true);
  assert.equal(result.exactCount, 0);
  assert.equal(result.geojson.features.length, 0);
  assert.equal(result.unmappedCount, 8000);
});

test("M07: extractComplaintFeatures maps genuine coordinates with priority colors", () => {
  const cases = [
    { ...normalizeCase({ key: "1", created: "8/01/2026 09:00:00 AM", borough: "Manhattan", problem: "Water Leak", agency: "DEP" }), lat: 40.75, lon: -73.98, pastDue: true },
    { ...normalizeCase({ key: "2", created: "8/30/2026 09:00:00 AM", borough: "Queens", problem: "Noise", agency: "NYPD" }), lat: 40.72, lon: -73.84 },
    { ...normalizeCase({ key: "3", created: "8/10/2026 09:00:00 AM", closed: "8/11/2026 09:00:00 AM", borough: "Bronx", problem: "Noise", agency: "NYPD" }), lat: 40.84, lon: -73.88 },
  ];
  const asOf = Date.parse("2026-08-30T12:00:00Z");
  const openOnly = extractComplaintFeatures(cases, asOf, false);
  assert.equal(openOnly.exactCount, 2);
  assert.equal(openOnly.geojson.features[0].properties.priority, "Critical");
  assert.equal(openOnly.geojson.features[0].properties.color, "#FF4545");
  assert.equal(classifyPrecision(cases[0]).precision, "Exact");
  assert.equal(classifyPriority(cases[2], asOf), "Resolved");
});

test("M08: department facilities and recommendation respect category, agency, and workload", () => {
  const city = getCityProfile("sample");
  const cases = [
    normalizeCase({ key: "1", created: "8/12/2026 09:00:00 AM", borough: "Brooklyn", problem: "Water System", agency: "DEP" }),
    normalizeCase({ key: "2", created: "8/12/2026 09:00:00 AM", borough: "Queens", problem: "Street Condition", agency: "DOT" }),
  ];
  const depts = buildDepartmentFeatures(city, cases);
  assert.equal(depts.features.length, 5);
  const dep = depts.features.find(f => f.properties.id === "DEP");
  assert.equal(dep.properties.unresolved, 1);

  const rec = recommendDepartment(cases[0], city, cases);
  assert.equal(rec.department.id, "DEP");
  assert.match(rec.reason, /agency|category/i);
});

test("M03: location-agnostic city profile switches cleanly to Nagar (India) with estimated wards", () => {
  const nagar = getCityProfile("india");
  assert.equal(nagar.id, "nagar");
  assert.equal(nagar.divisionLabel, "Ward");
  const summary = {
    byBorough: [
      { borough: "Ward 1 - Gandhi Nagar", total: 10, open: 4, closed: 6 },
      { borough: "Ward 11 - Kalyani Nagar", total: 15, open: 9, closed: 6 },
    ],
  };
  const zones = buildZoneFeatures(nagar, summary, [], "open");
  assert.equal(zones.features.length, 2);
  assert.equal(zones.features[0].properties.official, false);
  assert.equal(zones.features[0].properties.zoneType, "estimated-ward");
});

test("City bounds & search: padBounds and resolveCityByQuery scope to city", async () => {
  const padded = padBounds([[-74.2, 40.5], [-73.7, 40.9]], 0.2);
  assert.ok(padded[0][0] < -74.2 && padded[1][0] > -73.7);

  const nyc = await resolveCityByQuery("New York");
  assert.equal(nyc.id, "nyc");

  const pune = await resolveCityByQuery("Pune", async () => ({
    ok: true,
    json: async () => ([{
      display_name: "Pune, Maharashtra, India",
      lat: "18.5204",
      lon: "73.8567",
      boundingbox: ["18.41", "18.63", "73.74", "73.98"],
    }]),
  }));
  assert.equal(pune.name, "Pune");
  assert.deepEqual(pune.bounds, [[73.74, 18.41], [73.98, 18.63]]);
});

test("Active-area blocks: zero-count zones remain in GeoJSON as neutral grey", () => {
  const nyc = getCityProfile("sample");
  const summary = {
    byBorough: [
      { borough: "Brooklyn", total: 5, open: 3, closed: 2 },
      { borough: "Queens", total: 4, open: 0, closed: 4 },
    ],
  };
  const openZones = buildZoneFeatures(nyc, summary, [], "open");
  const queens = openZones.features.find(f => f.properties.name === "Queens");
  assert.equal(queens.properties.importanceTier, "neutral");
  assert.equal(queens.properties.tierColor, "#71717A");
});

test("Custom city with no complaints filed renders zero blocks", async () => {
  const pune = await resolveCityByQuery("Pune", async () => ({
    ok: true,
    json: async () => ([{
      display_name: "Pune, Maharashtra, India",
      lat: "18.5204",
      lon: "73.8567",
      boundingbox: ["18.41", "18.63", "73.74", "73.98"],
    }]),
  }));
  const nycSummary = {
    byBorough: [{ borough: "Brooklyn", total: 10, open: 5, closed: 5 }],
  };
  const zones = buildZoneFeatures(pune, nycSummary, [], "open");
  assert.equal(zones.features.length, 0);
});

test("Block importance ranking assigns high (red), mid (yellow), and low (green)", () => {
  const nyc = getCityProfile("sample");
  const summary = {
    byBorough: [
      { borough: "Brooklyn", total: 100, open: 80, closed: 20 },
      { borough: "Queens", total: 90, open: 60, closed: 30 },
      { borough: "Bronx", total: 70, open: 40, closed: 30 },
      { borough: "Manhattan", total: 50, open: 20, closed: 30 },
      { borough: "Staten Island", total: 20, open: 5, closed: 15 },
    ],
  };
  const zones = buildZoneFeatures(nyc, summary, [], "open");
  const byName = new Map(zones.features.map(f => [f.properties.name, f.properties.importanceTier]));
  assert.equal(byName.get("Brooklyn"), "high");
  assert.equal(byName.get("Queens"), "high");
  assert.equal(byName.get("Bronx"), "mid");
  assert.equal(byName.get("Manhattan"), "mid");
  assert.equal(byName.get("Staten Island"), "low");
});

test("rankAreas edge cases: ties, all-equal, all-zero, single-area, unavailable, and dynamic swap", () => {
  const tied = rankAreas([
    { name: "A", count: 10 },
    { name: "B", count: 10 },
    { name: "C", count: 5 },
    { name: "D", count: 0 },
  ]);
  assert.equal(tied.byName.get("A").tier, tied.byName.get("B").tier);
  assert.equal(tied.byName.get("A").rank, 1);
  assert.equal(tied.byName.get("B").rank, 1);
  assert.equal(tied.byName.get("D").tier, "neutral");

  const allEqual = rankAreas([{ name: "A", count: 7 }, { name: "B", count: 7 }]);
  assert.equal(allEqual.state, "all-equal");
  assert.equal(allEqual.byName.get("A").tier, "mid");

  const allZero = rankAreas([{ name: "A", count: 0 }, { name: "B", count: 0 }]);
  assert.equal(allZero.state, "all-zero");
  assert.equal(allZero.byName.get("A").tier, "neutral");

  const single = rankAreas([{ name: "A", count: 4 }, { name: "B", count: 0 }]);
  assert.equal(single.state, "single-area");
  assert.equal(single.byName.get("A").limitedComparison, true);

  const missing = rankAreas([{ name: "A", count: null }]);
  assert.equal(missing.state, "unavailable");
  assert.equal(missing.byName.get("A").tier, "unavailable");
});

test("Animated complaint preview: buildComplaintPreview and live coordinate forwarding", () => {
  const asOf = Date.parse("2026-08-30T12:00:00Z");
  const liveRow = normalizeLiveRow({
    unique_key: "L-101",
    created_date: "2026-08-30T09:00:00.000Z",
    complaint_type: "Water Leak",
    borough: "BROOKLYN",
    status: "Open",
    latitude: "40.6782",
    longitude: "-73.9442",
  });
  assert.equal(liveRow.latitude, 40.6782);
  assert.equal(liveRow.longitude, -73.9442);

  const preview = buildComplaintPreview(liveRow, asOf);
  assert.equal(preview.key, "L-101");
  assert.equal(preview.borough, "Brooklyn");
  assert.equal(preview.agency, "Unassigned");
  assert.equal(preview.timeSince, "3h ago");
  assert.equal(formatTimeSince(null, asOf), "Not available");
});
