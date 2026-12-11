// The live city feed. No key, cross-origin reads are open.
// The page keeps its sample when this fails, so every error here is plain and short.
import {normalizeCase} from "./normalize.js";

export const LIVE_URL = "https://data.cityofnewyork.us/resource/erm2-nwe9.json";
export const LIVE_TIMEOUT_MS = 15000;

export function normalizeLiveRow(row) {
  return normalizeCase({
    key: row.unique_key,
    opened: row.created_date,
    closed: row.closed_date,
    agency: row.agency,
    problem: row.complaint_type,
    borough: row.borough,
    status: row.status,
    latitude: row.latitude,
    longitude: row.longitude,
  }, "live");
}

/**
 * Fetch the newest requests. `fetchImpl` and `timeoutMs` exist so the test can
 * check the 15 second path without waiting 15 seconds.
 */
export async function fetchLive(fetchImpl = globalThis.fetch, timeoutMs = LIVE_TIMEOUT_MS, limit = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = LIVE_URL + "?$limit=" + limit + "&$order=created_date DESC";
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {Accept: "application/json"},
    });
    if (!response.ok) {
      throw new Error("The live feed replied with status " + response.status + ".");
    }
    const payload = await response.json();
    if (!Array.isArray(payload) || !payload.length) {
      throw new Error("The live feed sent no rows.");
    }
    const cases = payload
      .map(normalizeLiveRow)
      .filter(item => item.key && item.opened !== null);
    if (!cases.length) throw new Error("The live feed sent no readable rows.");
    return cases;
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error("The live feed did not answer in " + Math.round(timeoutMs / 1000) + " seconds.");
    }
    throw new Error(error && error.message ? error.message : "The live feed could not be read.");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Query the authorized NYC Open Data feed for reports matching the same
 * complaint type and geographic area, excluding the selected case.
 */
export async function fetchRelatedReports(complaintType, borough, excludeKey, fetchImpl = globalThis.fetch) {
  const cleanType = String(complaintType || "").trim();
  const cleanBorough = String(borough || "").trim().toUpperCase();
  if (!cleanType) return [];

  const esc = v => v.replace(/'/g, "''");
  const clauses = [`complaint_type='${esc(cleanType)}'`];
  if (cleanBorough && cleanBorough !== "UNKNOWN") {
    clauses.push(`borough='${esc(cleanBorough)}'`);
  }
  const url = `${LIVE_URL}?$where=${encodeURIComponent(clauses.join(" AND "))}&$limit=10&$order=created_date DESC`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIVE_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok) {
      throw new Error(`Open city feed returned status ${response.status}.`);
    }
    const payload = await response.json();
    if (!Array.isArray(payload)) return [];
    return payload
      .map(normalizeLiveRow)
      .filter(item => item.key && item.key !== String(excludeKey || ""))
      .slice(0, 6);
  } finally {
    clearTimeout(timer);
  }
}
