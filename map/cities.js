/**
 * Location-agnostic city profiles for the Synapse Operations Map.
 * New cities only require boundaries, department metadata, and dataset mapping.
 */

export const CITY_PROFILES = {
  nyc: {
    id: "nyc",
    name: "New York City",
    country: "United States",
    divisionLabel: "Borough",
    divisionPlural: "Boroughs",
    bounds: [[-74.2591, 40.4774], [-73.7002, 40.9176]],
    center: [-73.9712, 40.7128],
    zoom: 9.9,
    timezone: "America/New_York",
    zoneStrategy: "administrative-fallback",
    dataSourceLabel: "NYC Open Data · 311 Service Requests (Borough-level)",
    coordinatePrecision: "administrative",
    departments: [
      { id: "DEP", name: "Dept. of Environmental Protection", category: "Water & Sewer", categories: ["Water System", "Sewer", "Water Leak", "Street Flooding"] },
      { id: "DOT", name: "Dept. of Transportation", category: "Roads & Lighting", categories: ["Street Condition", "Street Light Condition", "Traffic Signal Condition", "Pothole"] },
      { id: "DSNY", name: "Dept. of Sanitation", category: "Waste Management", categories: ["Dirty Condition", "Missed Collection", "Illegal Dumping", "Sanitation Condition"] },
      { id: "NYPD", name: "NYC Police Department", category: "Noise & Enforcement", categories: ["Noise - Residential", "Noise - Commercial", "Illegal Parking", "Blocked Driveway"] },
      { id: "HPD", name: "Housing Preservation & Dev.", category: "Housing & Heating", categories: ["HEAT/HOT WATER", "UNSANITARY CONDITION", "PLUMBING", "PAINT/PLASTER"] },
    ],
    supportedLayers: ["zones", "concentration", "priorities", "departments", "complaints", "resolved"],
  },
  nagar: {
    id: "nagar",
    name: "Nagar (Sample)",
    country: "India",
    divisionLabel: "Ward",
    divisionPlural: "Wards",
    bounds: [[73.78, 18.45], [73.96, 18.60]],
    center: [73.87, 18.525],
    zoom: 11.4,
    timezone: "Asia/Kolkata",
    zoneStrategy: "estimated-service-area",
    dataSourceLabel: "Sample data — fictional city (Ward-level)",
    coordinatePrecision: "administrative",
    departments: [
      { id: "NMC-WATER", name: "Nagar Water Works", category: "Water Supply", categories: ["Water Leak", "Drainage"] },
      { id: "NMC-ROADS", name: "Nagar Roads & Lighting", category: "Roads & Lighting", categories: ["Road Damage", "Street Light"] },
      { id: "NMC-SWM", name: "Nagar Solid Waste Mgmt.", category: "Waste Management", categories: ["Garbage"] },
      { id: "NMC-NOISE", name: "Nagar Civic Enforcement", category: "Public Nuisance", categories: ["Noise"] },
    ],
    supportedLayers: ["zones", "concentration", "priorities", "departments"],
  },
};

export function getCityProfile(sourceOrId) {
  if (sourceOrId === "india" || sourceOrId === "nagar") return CITY_PROFILES.nagar;
  return CITY_PROFILES[sourceOrId] || CITY_PROFILES.nyc;
}

export function padBounds(bounds, ratio = 0.18) {
  const [[west, south], [east, north]] = bounds;
  const dx = Math.max(0.02, (east - west) * ratio);
  const dy = Math.max(0.02, (north - south) * ratio);
  return [[west - dx, south - dy], [east + dx, north + dy]];
}

export async function resolveCityByQuery(query, fetchImpl = globalThis.fetch) {
  const clean = String(query || "").trim();
  if (!clean) throw new Error("Enter a city name.");
  const lower = clean.toLowerCase();

  if (lower === "nyc" || lower.includes("new york")) return CITY_PROFILES.nyc;
  if (lower.includes("nagar")) return CITY_PROFILES.nagar;

  if (typeof fetchImpl !== "function") {
    throw new Error("City lookup is unavailable.");
  }

  const url = "https://nominatim.openstreetmap.org/search?format=json&limit=1&q=" + encodeURIComponent(clean);
  const response = await fetchImpl(url, {
    headers: { Accept: "application/json" },
  });
  if (!response.ok) throw new Error("Could not look up that city.");
  const hits = await response.json();
  if (!Array.isArray(hits) || !hits.length) {
    throw new Error(`No city found for "${clean}".`);
  }
  const hit = hits[0];
  const [south, north, west, east] = (hit.boundingbox || []).map(Number);
  const lat = Number(hit.lat);
  const lon = Number(hit.lon);
  if (![south, north, west, east, lat, lon].every(Number.isFinite)) {
    throw new Error(`Invalid bounds returned for "${clean}".`);
  }
  const label = String(hit.display_name || clean).split(",")[0].trim();
  return {
    id: "custom-" + label.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
    name: label,
    country: "",
    divisionLabel: "Area",
    divisionPlural: "Areas",
    bounds: [[west, south], [east, north]],
    center: [lon, lat],
    zoom: 11,
    timezone: "UTC",
    zoneStrategy: "custom-city-view",
    dataSourceLabel: `Focused view: ${label}`,
    coordinatePrecision: "administrative",
    departments: [],
    supportedLayers: ["zones", "concentration", "complaints"],
  };
}
