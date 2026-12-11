/**
 * Complaint coordinate extraction, precision classification,
 * and municipal department intelligence (pure functions, no DOM).
 */
import { isOpen } from "../normalize.js";
import { classifyPriority, PRIORITY_COLORS } from "./zones.js";

/**
 * Verified NYC municipal department headquarters / operations centers (WGS84).
 * Publicly documented civic addresses; no fabricated field depots.
 */
const VERIFIED_FACILITIES = {
  nyc: [
    { id: "DEP", name: "NYC DEP Headquarters", category: "Water & Sewer", lon: -73.8442, lat: 40.7357, jurisdiction: "Citywide", source: "NYC Open Data / 59-17 Junction Blvd" },
    { id: "DOT", name: "NYC DOT Operations", category: "Roads & Lighting", lon: -74.0069, lat: 40.7082, jurisdiction: "Citywide", source: "NYC Open Data / 55 Water St" },
    { id: "DSNY", name: "NYC Sanitation HQ", category: "Waste Management", lon: -74.0046, lat: 40.7155, jurisdiction: "Citywide", source: "NYC Open Data / 125 Worth St" },
    { id: "NYPD", name: "NYPD 1 Police Plaza", category: "Noise & Enforcement", lon: -74.0014, lat: 40.7123, jurisdiction: "Citywide", source: "NYC Open Data / 1 Police Plaza" },
    { id: "HPD", name: "NYC HPD Headquarters", category: "Housing & Heating", lon: -74.0036, lat: 40.7136, jurisdiction: "Citywide", source: "NYC Open Data / 100 Gold St" },
  ],
  nagar: [],
};

export function classifyPrecision(item) {
  const lat = Number(item.latitude ?? item.lat);
  const lon = Number(item.longitude ?? item.lon);
  if (
    Number.isFinite(lat) && Number.isFinite(lon) &&
    lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 &&
    !(lat === 0 && lon === 0)
  ) {
    return { precision: "Exact", lat, lon };
  }
  if (item.borough && item.borough !== "Unknown") {
    return { precision: "Administrative area only", lat: null, lon: null };
  }
  return { precision: "Unknown", lat: null, lon: null };
}

export function formatTimeSince(openedMs, asOfMs = Date.now()) {
  if (!Number.isFinite(openedMs) || !Number.isFinite(asOfMs)) return "Not available";
  const diffMs = Math.max(0, asOfMs - openedMs);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return mins <= 1 ? "1m ago" : `${mins}m ago`;
  const hours = Math.floor(diffMs / 3600000);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(diffMs / 86400000);
  return days === 1 ? "1d ago" : `${days}d ago`;
}

export function buildComplaintPreview(item, asOfMs = Date.now()) {
  if (!item) return null;
  const priority = classifyPriority(item, asOfMs);
  const title = item.title && item.title !== item.problem ? item.title : "";
  return {
    key: String(item.key || "Unknown"),
    problem: item.problem || "Unspecified",
    borough: item.borough || "Not available",
    status: item.status || "Not available",
    agency: item.agency && item.agency !== "Not stated" ? item.agency : "Unassigned",
    priority,
    color: PRIORITY_COLORS[priority] || PRIORITY_COLORS.Low,
    timeSince: formatTimeSince(item.opened, asOfMs),
    description: title,
  };
}

/**
 * Build GeoJSON points ONLY for complaints with genuine coordinates.
 * Never fabricates coordinates for administrative-area-only records.
 */
export function extractComplaintFeatures(cases, asOf, includeResolved = false) {
  const features = [];
  let unmappedCount = 0;

  for (const item of cases) {
    const open = isOpen(item);
    if (!open && !includeResolved) continue;
    const { precision, lat, lon } = classifyPrecision(item);
    if (precision !== "Exact") {
      unmappedCount++;
      continue;
    }
    const preview = buildComplaintPreview(item, asOf);
    features.push({
      type: "Feature",
      id: item.key,
      geometry: { type: "Point", coordinates: [lon, lat] },
      properties: {
        ...preview,
        precision,
      },
    });
  }

  return {
    geojson: { type: "FeatureCollection", features },
    exactCount: features.length,
    unmappedCount,
  };
}

export function buildDepartmentFeatures(cityProfile, cases = [], asOf = Date.now()) {
  const facilities = VERIFIED_FACILITIES[cityProfile.id] || [];
  const counts = new Map(facilities.map(f => [f.id, { assigned: 0, unresolved: 0, critical: 0 }]));

  for (const item of cases) {
    const bucket = counts.get(item.agency);
    if (!bucket) continue;
    bucket.assigned++;
    if (isOpen(item)) {
      bucket.unresolved++;
      if (classifyPriority(item, asOf) === "Critical") bucket.critical++;
    }
  }

  return {
    type: "FeatureCollection",
    features: facilities.map(f => {
      const stats = counts.get(f.id) || { assigned: 0, unresolved: 0, critical: 0 };
      return {
        type: "Feature",
        id: f.id,
        geometry: { type: "Point", coordinates: [f.lon, f.lat] },
        properties: {
          ...f,
          assigned: stats.assigned,
          unresolved: stats.unresolved,
          critical: stats.critical,
        },
      };
    }),
  };
}

export function recommendDepartment(complaint, cityProfile, cases = [], asOf = Date.now()) {
  const depts = cityProfile?.departments || [];
  if (!depts.length || !complaint) return null;

  const problemLower = String(complaint.problem || "").toLowerCase();
  const agencyUpper = String(complaint.agency || "").toUpperCase();

  const workload = new Map(depts.map(d => [d.id, 0]));
  for (const item of cases) {
    if (isOpen(item) && workload.has(item.agency)) {
      workload.set(item.agency, workload.get(item.agency) + 1);
    }
  }
  void asOf;

  const scored = depts.map(dept => {
    let score = 0;
    const reasons = [];
    if (dept.id === agencyUpper) {
      score += 50;
      reasons.push("matches reported agency");
    }
    if (dept.categories.some(cat => problemLower.includes(cat.toLowerCase()) || cat.toLowerCase().includes(problemLower))) {
      score += 40;
      reasons.push("matches complaint category");
    }
    const openCount = workload.get(dept.id) || 0;
    return { department: dept, score, openCount, reasons };
  });

  scored.sort((a, b) => b.score - a.score || a.openCount - b.openCount);
  const best = scored[0];
  return {
    department: best.department,
    reason: best.reasons.length ? best.reasons.join(" & ") : "lowest open backlog in city profile",
    workloadOpen: best.openCount,
  };
}
