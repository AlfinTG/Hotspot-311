/**
 * Shared live-feed synchronization service (used by both 2-minute timer and POST /api/sync).
 * Preserves citizen-submitted records and never updates lastUpdatedAt on failure.
 */
import { LIVE_URL, LIVE_TIMEOUT_MS, normalizeLiveRow } from "../live.js";
import { databaseConfigured, withClient } from "./db.js";

const state = {
  running: false,
  lastAttemptAt: null,
  lastUpdatedAt: null,
  lastAdded: 0,
  lastError: null,
};

let inFlight = null;

export function getSyncStatus() {
  return { ...state };
}

export async function syncLiveFeed(fetchImpl = globalThis.fetch, timeoutMs = LIVE_TIMEOUT_MS, limit = 200) {
  if (inFlight) return inFlight;

  inFlight = (async () => {
    state.running = true;
    const attemptIso = new Date().toISOString();
    state.lastAttemptAt = attemptIso;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const url = `${LIVE_URL}?$limit=${limit}&$order=created_date DESC`;
      const response = await fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: "application/json" },
      });
      if (!response.ok) {
        throw new Error(`Live feed HTTP ${response.status}`);
      }
      const payload = await response.json();
      if (!Array.isArray(payload)) {
        throw new Error("Live feed returned invalid payload.");
      }

      const rows = payload
        .map(normalizeLiveRow)
        .filter(item => item.key && item.opened !== null);

      let added = 0;
      if (databaseConfigured() && rows.length) {
        added = await withClient(async client => {
          let insertedCount = 0;
          for (let start = 0; start < rows.length; start += 200) {
            const batch = rows.slice(start, start + 200);
            const params = [];
            const tuples = [];
            batch.forEach((item, idx) => {
              const base = idx * 8;
              tuples.push(
                `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8})`,
              );
              params.push(
                item.key,
                item.opened === null ? null : new Date(item.opened),
                item.closed === null ? null : new Date(item.closed),
                item.agency,
                item.problem,
                item.borough,
                item.status,
                "live",
              );
            });
            const res = await client.query(
              "insert into cases (key, opened, closed, agency, problem, borough, status, source) values " +
              tuples.join(",") +
              " on conflict (key) do nothing",
              params,
            );
            insertedCount += res.rowCount || 0;
          }
          return insertedCount;
        });
      }

      state.lastUpdatedAt = attemptIso;
      state.lastAdded = added;
      state.lastError = null;
      console.log(`[sync] ${attemptIso} ok fetched=${rows.length} added=${added}`);
      return { ok: true, at: attemptIso, fetched: rows.length, added, lastUpdatedAt: state.lastUpdatedAt };
    } catch (error) {
      const msg = error?.name === "AbortError" ? "Live feed request timed out." : (error?.message || "Sync failed.");
      state.lastError = msg;
      console.log(`[sync] ${attemptIso} failed added=0 error=${msg}`);
      return { ok: false, at: attemptIso, added: 0, error: msg, lastUpdatedAt: state.lastUpdatedAt };
    } finally {
      clearTimeout(timer);
      state.running = false;
      inFlight = null;
    }
  })();

  return inFlight;
}

export function startAutoSync(intervalMs = 120_000) {
  const timer = setInterval(() => {
    syncLiveFeed().catch(() => {});
  }, intervalMs);
  if (typeof timer.unref === "function") timer.unref();
  return timer;
}
