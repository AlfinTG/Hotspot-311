// Endpoint and records tests against a real Postgres.
// The test starts an embedded Postgres, so it needs no cloud account.
import test, {before, after} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

import {readRequests} from "../csv.js";
import {normalizeCase} from "../normalize.js";
import {buildSummary} from "../summary.js";

const here = path.dirname(fileURLToPath(import.meta.url));

let EmbeddedPostgres = null;
try {
  EmbeddedPostgres = (await import("embedded-postgres")).default;
} catch {
  EmbeddedPostgres = null;
}
const skip = EmbeddedPostgres ? false : "embedded-postgres is not installed. Run npm install.";

const csvText = await fs.readFile(path.resolve(here, "../data/requests.csv"), "utf8");
const sample = readRequests(csvText).map(row => normalizeCase(row, "sample"));
const localCity = buildSummary(sample, {});

let pgServer = null;
let pgDir = "";
let httpServer = null;
let base = "";

async function call(pathname, options) {
  const response = await fetch(base + pathname, options);
  const body = await response.json().catch(() => null);
  return {status: response.status, body};
}
const get = pathname => call(pathname);
const post = (pathname, payload) => call(pathname, {
  method: "POST",
  headers: {"Content-Type": "application/json"},
  body: JSON.stringify(payload || {}),
});
const patch = (pathname, payload) => call(pathname, {
  method: "PATCH",
  headers: {"Content-Type": "application/json"},
  body: JSON.stringify(payload || {}),
});

before(async () => {
  if (!EmbeddedPostgres) return;
  const port = 57000 + Math.floor(Math.random() * 500);
  pgDir = await fs.mkdtemp(path.join(os.tmpdir(), "hotspot311-pg-"));
  pgServer = new EmbeddedPostgres({
    databaseDir: pgDir,
    user: "postgres",
    password: "postgres",
    port,
    persistent: true,
  });
  await pgServer.initialise();
  await pgServer.start();
  await pgServer.createDatabase("hotspot");
  process.env.DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:" + port + "/hotspot";

  const {createApp} = await import("../server/index.js");
  const app = createApp();
  await new Promise(resolve => {
    httpServer = app.listen(0, "127.0.0.1", resolve);
  });
  base = "http://127.0.0.1:" + httpServer.address().port;

  const seeded = await post("/api/seed");
  assert.equal(seeded.status, 200, "seed works");
});

after(async () => {
  if (httpServer) await new Promise(resolve => httpServer.close(resolve));
  const {closePool} = await import("../server/db.js");
  await closePool();
  if (pgServer) await pgServer.stop();
  if (pgDir) await fs.rm(pgDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}).catch(() => {});
});

test("C1 one service serves the page and the API", {skip}, async () => {
  const page = await fetch(base + "/");
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Hotspot 311/);
  const health = await get("/api/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.db, true);
});

test("C2 seed is idempotent: two more runs do not duplicate rows", {skip}, async () => {
  const first = await post("/api/seed");
  assert.equal(first.status, 200);
  assert.equal(first.body.read, 8000);
  assert.equal(first.body.total, 8000);
  assert.equal(first.body.added, 0);

  const second = await post("/api/seed");
  assert.equal(second.body.total, 8000);
  assert.equal(second.body.added, 0);
});

test("C3 SQL summary matches the counts the page computes from the CSV", {skip}, async () => {
  const {status, body} = await get("/api/summary");
  assert.equal(status, 200);
  assert.equal(body.source, "database");
  assert.equal(body.totals.total, localCity.totals.total);
  assert.equal(body.totals.open, localCity.totals.open);
  assert.equal(body.totals.closed, localCity.totals.closed);
  assert.ok(Math.abs(body.totals.medianCloseHours - localCity.totals.medianCloseHours) < 0.001);
  assert.ok(body.totals.medianCloseHours > 0 && body.totals.medianCloseHours < 48);
  assert.equal(body.byDay.length, 4, "four real days");
  assert.equal(body.byDay[0].day, "2026-08-04");

  const boroughSum = body.byBorough.reduce((sum, entry) => sum + entry.total, 0);
  assert.equal(boroughSum, body.totals.total, "borough rows add up");

  for (const local of localCity.byBorough) {
    const remote = body.byBorough.find(entry => entry.borough === local.borough);
    assert.ok(remote, "SQL has " + local.borough);
    assert.equal(remote.total, local.total, local.borough + " total");
    assert.equal(remote.open, local.open, local.borough + " open");
    assert.equal(remote.topProblem, local.topProblem, local.borough + " top problem");
  }
  for (const local of localCity.byProblem) {
    const remote = body.byProblem.find(entry => entry.problem === local.problem);
    assert.equal(remote.total, local.total, local.problem + " total");
    assert.equal(remote.open, local.open, local.problem + " open");
  }
});

test("C3 summary respects the current filter", {skip}, async () => {
  const {status, body} = await get("/api/summary?borough=Brooklyn&status=open");
  const local = buildSummary(sample, {borough: "Brooklyn", status: "open"});
  assert.equal(status, 200);
  assert.equal(body.totals.total, local.totals.total);
  assert.equal(body.totals.open, local.totals.total, "open only");
  assert.equal(body.totals.closed, 0);
  assert.equal(body.byBorough.length, 1);
  assert.equal(body.byBorough[0].borough, "Brooklyn");
});

test("C3 the five cards and age bands match the page", {skip}, async () => {
  const {body} = await get("/api/summary");
  assert.equal(body.insights.open, body.totals.open);
  assert.equal(body.insights.noOwner, body.totals.open, "no work items yet, so every open case has no owner");
  assert.equal(body.insights.pastDue, 43);
  assert.equal(body.insights.closedOnReference, localCity.insights.closedOnReference);
  assert.equal(body.referenceDay, localCity.referenceDay);
  assert.ok(Math.abs(body.insights.medianAgeDays - localCity.insights.medianAgeDays) < 0.001);
  assert.deepEqual(body.byAge.map(band => band.total), localCity.byAge.map(band => band.total));
  assert.equal(body.byAge.reduce((sum, band) => sum + band.total, 0), body.totals.open);
});

test("GET /api/queue lists open cases with the desk fields", {skip}, async () => {
  const {status, body} = await get("/api/queue?borough=Queens");
  assert.equal(status, 200);
  assert.ok(body.rows.length > 0 && body.rows.length <= 20);
  for (const row of body.rows) {
    assert.equal(row.borough, "Queens");
    assert.equal(row.pastDue, false);
    assert.ok(row.key && row.opened);
  }
});

test("KPI filters open the rows behind the number", {skip}, async () => {
  const summary = await get("/api/summary");
  const none = await get("/api/cases?owner=none&limit=1");
  assert.equal(none.status, 200);
  assert.equal(none.body.total, summary.body.insights.noOwner);

  let ageTotal = 0;
  for (const band of ["0-2", "3-7", "8-30", "30+"]) {
    const rows = await get("/api/cases?status=open&age=" + encodeURIComponent(band) + "&limit=1");
    assert.equal(rows.status, 200);
    ageTotal += rows.body.total;
  }
  assert.equal(ageTotal, summary.body.totals.open, "age bands add up to open cases");

  const closed = await get("/api/cases?closedDay=" + summary.body.referenceDay + "&limit=1");
  assert.equal(closed.body.total, summary.body.insights.closedOnReference);

  const search = await get("/api/cases?q=Queens&limit=5");
  assert.ok(search.body.total > 0);
  for (const row of search.body.rows) assert.equal(row.borough, "Queens");
});

test("GET /api/cases pages the same total as the summary", {skip}, async () => {
  const summary = await get("/api/summary?borough=Queens");
  const first = await get("/api/cases?borough=Queens&limit=5&offset=0");
  assert.equal(first.status, 200);
  assert.equal(first.body.total, summary.body.totals.total);
  assert.equal(first.body.rows.length, 5);
  const second = await get("/api/cases?borough=Queens&limit=5&offset=5");
  assert.notEqual(first.body.rows[0].key, second.body.rows[0].key);
  for (const row of first.body.rows) {
    assert.equal(row.borough, "Queens");
    assert.ok(row.key && row.opened);
  }
  const drain = await get("/api/cases?borough=Queens&limit=500&offset=0");
  assert.equal(drain.body.rows.length, Math.min(500, drain.body.total));
});

test("GET /api/cases/:key returns one case, or a plain 404", {skip}, async () => {
  const list = await get("/api/cases?limit=1");
  const key = list.body.rows[0].key;
  const found = await get("/api/cases/" + key);
  assert.equal(found.status, 200);
  assert.equal(found.body.case.key, key);
  assert.ok(Array.isArray(found.body.workItems));
  assert.ok(Array.isArray(found.body.history));

  const missing = await get("/api/cases/does-not-exist");
  assert.equal(missing.status, 404);
  assert.match(missing.body.error, /not in the database/);
});

test("C4 desk: take a case, add proof, close, and every step is in history", {skip}, async () => {
  const list = await get("/api/cases?status=open&limit=1");
  const key = list.body.rows[0].key;

  const noOwner = await post("/api/work-items", {case_key: key});
  assert.equal(noOwner.status, 400);
  assert.match(noOwner.body.error, /owner/i);

  const unknownCase = await post("/api/work-items", {case_key: "nope", owner: "Alfin"});
  assert.equal(unknownCase.status, 404);

  const created = await post("/api/work-items", {
    case_key: key,
    owner: "Alfin",
    due: "2026-12-18",
    opened_by: "Alfin",
  });
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.ok(id);

  const updated = await patch("/api/work-items/" + id, {owner: "Arijit", due: "2026-12-20"});
  assert.equal(updated.status, 200);
  assert.equal(updated.body.owner, "Arijit");

  const blocked = await post("/api/work-items/" + id + "/close", {by: "Alfin"});
  assert.equal(blocked.status, 400);
  assert.equal(blocked.body.error, "Add a proof note before you close this case.");

  const proof = await post("/api/work-items/" + id + "/proof", {
    note: "Called the agency. Officer will revisit on Friday.",
    by: "Alfin",
  });
  assert.equal(proof.status, 201);

  const closed = await post("/api/work-items/" + id + "/close", {by: "Alfin", note: "Work confirmed."});
  assert.equal(closed.status, 200);
  assert.equal(closed.body.state, "closed");
  assert.ok(closed.body.closed_at);

  const detail = await get("/api/cases/" + key);
  assert.equal(detail.body.workItems.length, 1);
  assert.equal(detail.body.workItems[0].proofs.length, 1);
  assert.match(detail.body.workItems[0].proofs[0].note, /Called the agency/);

  const history = await get("/api/history?case=" + key);
  assert.equal(history.status, 200);
  const actions = history.body.history.map(row => row.action);
  assert.deepEqual(actions, ["closed", "proof_added", "work_item_updated", "work_item_opened"]);
  const closedRow = history.body.history[0];
  assert.equal(closedRow.old_state, "open");
  assert.equal(closedRow.new_state, "closed");
  assert.equal(closedRow.by, "Alfin");
  assert.ok(closedRow.at);
  const times = history.body.history.map(row => Date.parse(row.at));
  for (let index = 1; index < times.length; index++) {
    assert.ok(times[index - 1] >= times[index], "history is newest first");
  }
});

test("C4 a patch to closed without proof is also refused", {skip}, async () => {
  const list = await get("/api/cases?status=open&limit=2");
  const key = list.body.rows[1].key;
  const created = await post("/api/work-items", {case_key: key, owner: "Desk officer"});
  assert.equal(created.status, 201);

  const blocked = await patch("/api/work-items/" + created.body.id, {state: "closed"});
  assert.equal(blocked.status, 400);
  assert.equal(blocked.body.error, "Add a proof note before you close this case.");

  const patched = await patch("/api/work-items/" + created.body.id, {state: "in_progress"});
  assert.equal(patched.status, 200);
  assert.equal(patched.body.state, "in_progress");
});

test("PART B a case note is written to history with who wrote it", {skip}, async () => {
  const list = await get("/api/cases?status=open&limit=1");
  const key = list.body.rows[0].key;

  const empty = await post("/api/cases/" + key + "/note", {});
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /short note/i);

  const saved = await post("/api/cases/" + key + "/note", {
    note: "Officer called the ward office.",
    by: "Arijit",
  });
  assert.equal(saved.status, 201);
  assert.equal(saved.body.action, "note_added");
  assert.equal(saved.body.by, "Arijit");

  const detail = await get("/api/cases/" + key);
  const note = detail.body.history.find(row => row.action === "note_added");
  assert.ok(note, "the panel timeline gets the note");
  assert.match(note.note, /ward office/);
  assert.equal(note.by, "Arijit");
  assert.ok(note.at);

  const missing = await post("/api/cases/nope/note", {note: "hello"});
  assert.equal(missing.status, 404);
});

test("GET /api/history needs a case key", {skip}, async () => {
  const missing = await get("/api/history");
  assert.equal(missing.status, 400);
  assert.match(missing.body.error, /case key/i);
});
