/**
 * Pure geospatial zone & priority helpers (no DOM dependencies).
 * Preserves existing Synapse priority & age classification.
 */
import { isOpen } from "../normalize.js";
import { ageDays, bandForDays } from "../summary.js";
import { NYC_BOROUGHS_GEOJSON } from "./nyc-boroughs.js";
import { rankAreas } from "./ranking.js";

export const PRIORITY_COLORS = {
  Critical: "#FF4545",
  High: "#FB923C",
  Medium: "#FACC15",
  Low: "#4ADE80",
  Resolved: "#71717A",
};

/**
 * Derive priority consistently from existing Synapse open/pastDue/age rules.
 */
export function classifyPriority(item, asOf) {
  if (!isOpen(item)) return "Resolved";
  if (item.pastDue) return "Critical";
  const days = ageDays(item, asOf);
  if (days === null) return "Low";
  const band = bandForDays(days);
  if (band === "30+") return "Critical";
  if (band === "8-30") return "High";
  if (band === "3-7") return "Medium";
  return "Low";
}

export function computeBounds(geometry) {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;

  function visit(coords) {
    if (typeof coords[0] === "number") {
      if (coords[0] < minLon) minLon = coords[0];
      if (coords[0] > maxLon) maxLon = coords[0];
      if (coords[1] < minLat) minLat = coords[1];
      if (coords[1] > maxLat) maxLat = coords[1];
      return;
    }
    for (const child of coords) visit(child);
  }

  if (geometry && geometry.coordinates) visit(geometry.coordinates);
  if (!Number.isFinite(minLon)) return null;
  return [[minLon, minLat], [maxLon, maxLat]];
}

export function polygonCentroid(geometry) {
  const bounds = computeBounds(geometry);
  if (!bounds) return [0, 0];
  return [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2];
}

/**
 * Generate organic Ward polygons for Nagar (India) sample when no official GeoJSON is present.
 * Clearly marked official: false (estimated administrative wards).
 */
export function buildNagarEstimatedZones(cityProfile, wardNames) {
  const [[minLon, minLat], [maxLon, maxLat]] = cityProfile.bounds;
  const cx = (minLon + maxLon) / 2;
  const cy = (minLat + maxLat) / 2;
  const rx = (maxLon - minLon) * 0.44;
  const ry = (maxLat - minLat) * 0.44;
  const sorted = [...wardNames].filter(n => n && n !== "Unknown").sort();
  const count = Math.max(1, sorted.length);

  return {
    type: "FeatureCollection",
    features: sorted.map((name, index) => {
      const a0 = (index / count) * Math.PI * 2 - Math.PI / 2;
      const a1 = ((index + 1) / count) * Math.PI * 2 - Math.PI / 2;
      const mid = (a0 + a1) / 2;
      const rOuter = 0.92 + ((index % 3) * 0.06);
      const rInner = 0.22;
      const ring = [
        [cx + Math.cos(a0) * rx * rInner, cy + Math.sin(a0) * ry * rInner],
        [cx + Math.cos(a0) * rx * rOuter, cy + Math.sin(a0) * ry * rOuter],
        [cx + Math.cos(mid) * rx * (rOuter + 0.08), cy + Math.sin(mid) * ry * (rOuter + 0.08)],
        [cx + Math.cos(a1) * rx * rOuter, cy + Math.sin(a1) * ry * rOuter],
        [cx + Math.cos(a1) * rx * rInner, cy + Math.sin(a1) * ry * rInner],
        [cx + Math.cos(a0) * rx * rInner, cy + Math.sin(a0) * ry * rInner],
      ];
      return {
        type: "Feature",
        id: name,
        properties: {
          zoneId: `nagar-ward-${index + 1}`,
          municipalityId: cityProfile.id,
          name,
          zoneType: "estimated-ward",
          official: false,
          source: "Estimated ward sectors (no official boundary file)",
          version: "2026.1",
          areaKm2: 12.5,
        },
        geometry: { type: "Polygon", coordinates: [ring] },
      };
    }),
  };
}

/**
 * Enrich GeoJSON zone features with live metrics and dynamic tertile rankings.
 * Default metric: "total". Supports "total", "open", and "critical".
 */
export function buildZoneFeatures(cityProfile, summary, cases = [], metric = "total") {
  if (cityProfile.zoneStrategy === "custom-city-view") {
    return { type: "FeatureCollection", maxMetric: 1, rankingState: "unavailable", unmappedCount: 0, features: [] };
  }
  const byName = new Map((summary?.byBorough || []).map(b => [b.borough, b]));
  const baseCollection = cityProfile.id === "nagar"
    ? buildNagarEstimatedZones(cityProfile, (summary?.byBorough || []).map(b => b.borough))
    : NYC_BOROUGHS_GEOJSON;

  const asOf = summary?.asOf ? Date.parse(summary.asOf) : Date.now();
  const extraByZone = new Map();
  let unmappedCount = 0;

  for (const item of cases) {
    const zone = item.borough || "Unknown";
    if (zone === "Unknown") unmappedCount++;
    let bucket = extraByZone.get(zone);
    if (!bucket) {
      bucket = { total: 0, open: 0, closed: 0, critical: 0, high: 0, aging: 0, agencies: new Set() };
      extraByZone.set(zone, bucket);
    }
    bucket.total++;
    const open = isOpen(item);
    if (open) bucket.open++;
    else bucket.closed++;
    const prio = classifyPriority(item, asOf);
    if (prio === "Critical") bucket.critical++;
    if (prio === "High") bucket.high++;
    if (open && (prio === "Critical" || prio === "High")) bucket.aging++;
    if (item.agency && item.agency !== "Not stated") bucket.agencies.add(item.agency);
  }

  let maxMetric = 1;
  const enriched = baseCollection.features.map(feature => {
    const name = feature.properties.name;
    const agg = byName.get(name) || { total: 0, open: 0, closed: 0, topProblem: "", topProblemCount: 0 };
    const extra = extraByZone.get(name) || { total: 0, open: 0, closed: 0, critical: 0, high: 0, aging: 0, agencies: new Set() };
    const totalCount = cases.length ? extra.total : agg.total;
    const openCount = cases.length ? extra.open : agg.open;
    const closedCount = cases.length ? extra.closed : agg.closed;
    const criticalCount = extra.critical;
    const areaKm2 = feature.properties.areaKm2 || 1;
    const density = Number((openCount / areaKm2).toFixed(2));
    const value = metric === "open"
      ? openCount
      : metric === "critical"
        ? criticalCount
        : metric === "density"
          ? density
          : totalCount;
    if (value > maxMetric) maxMetric = value;

    return {
      ...feature,
      properties: {
        ...feature.properties,
        total: totalCount,
        open: openCount,
        closed: closedCount,
        critical: criticalCount,
        high: extra.high,
        aging: extra.aging,
        topProblem: agg.topProblem || "—",
        topProblemCount: agg.topProblemCount || 0,
        departments: [...extra.agencies].slice(0, 3).join(", ") || "—",
        density,
        metricValue: value,
      },
    };
  });

  const ranked = rankAreas(enriched.map(f => ({
    name: f.properties.name,
    count: f.properties.metricValue,
    open: f.properties.open,
    total: f.properties.total,
    critical: f.properties.critical,
  })));

  const features = enriched.map(f => {
    const rankInfo = ranked.byName.get(f.properties.name);
    return {
      ...f,
      properties: {
        ...f.properties,
        intensity: maxMetric > 0 ? Math.min(1, f.properties.metricValue / maxMetric) : 0,
        importanceRank: rankInfo?.rank ?? null,
        totalRanked: rankInfo?.totalRanked ?? 0,
        importanceTier: rankInfo?.tier ?? "neutral",
        tierLabel: rankInfo?.tierLabel ?? "No complaints",
        tierColor: rankInfo?.color ?? "#71717A",
        limitedComparison: Boolean(rankInfo?.limitedComparison),
      },
    };
  });

  return {
    type: "FeatureCollection",
    maxMetric,
    rankingState: ranked.state,
    unmappedCount,
    features,
  };
}
