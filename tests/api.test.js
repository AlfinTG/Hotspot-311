// One test for each endpoint when there is no database, plus the served page.
import test from "node:test";
import assert from "node:assert/strict";

delete process.env.DATABASE_URL;

const {createApp} = await import("../server/index.js");

const app = createApp();
const server = await new Promise(resolve => {
  const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
});
const base = "http://127.0.0.1:" + server.address().port;

test.after(() => new Promise(resolve => server.close(resolve)));

async function json(path, options) {
  const response = await fetch(base + path, options);
  return {status: response.status, body: await response.json()};
}

test("page loads from the sample with no server database (P1 to P7 regions)", async () => {
  const response = await fetch(base + "/");
  assert.equal(response.status, 200);
  const page = await response.text();
  for (const id of ["ask-panel", "filter-borough", "filter-problem", "filter-status",
    "borough-chart", "problem-chart", "map", "age-chart", "queue-body", "kpi-open",
    "drill", "desk", "live-button"]) {
    assert.ok(page.includes('id="' + id + '"'), "the page has " + id);
  }
  const csv = await fetch(base + "/data/requests.csv");
  assert.equal(csv.status, 200);
  assert.ok((await csv.text()).startsWith("Unique Key,Created Date"));
  const css = await fetch(base + "/style.css");
  assert.equal(css.status, 200);
});

test("PART B GET /api/health says db false and the page uses the file", async () => {
  const {status, body} = await json("/api/health");
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.db, false);
  assert.equal(typeof body.db, "boolean");
  assert.match(body.detail, /DATABASE_URL/);
});

test("PART B the page, CSS, JS and CSV still answer without a database", async () => {
  for (const file of ["/", "/style.css", "/panel.css", "/board.js", "/data/requests.csv", "/data/requests-india.csv"]) {
    const response = await fetch(base + file);
    assert.equal(response.status, 200, file + " answers 200");
  }
});

test("PART B the desk answers one plain line, not an error screen", async () => {
  for (const pathname of ["/api/summary", "/api/queue", "/api/cases?limit=1"]) {
    const {status, body} = await json(pathname);
    assert.equal(status, 503);
    assert.equal(body.error, "The database is not connected.");
  }
});

test("GET /api/summary answers 503 and a plain line, never an error screen", async () => {
  const {status, body} = await json("/api/summary");
  assert.equal(status, 503);
  assert.equal(body.error, "The database is not connected.");
});

test("GET /api/queue answers 503 without a database", async () => {
  const {status, body} = await json("/api/queue");
  assert.equal(status, 503);
  assert.equal(body.error, "The database is not connected.");
});

test("GET /api/cases answers 503 without a database", async () => {
  const {status, body} = await json("/api/cases?limit=10");
  assert.equal(status, 503);
  assert.equal(body.error, "The database is not connected.");
});

test("GET /api/cases/:key answers 503 without a database", async () => {
  const {status} = await json("/api/cases/69946550");
  assert.equal(status, 503);
});

test("POST /api/seed answers 503 without a database", async () => {
  const {status, body} = await json("/api/seed", {method: "POST"});
  assert.equal(status, 503);
  assert.match(body.error, /database/i);
});

test("POST /api/work-items checks the body before it touches the database", async () => {
  const empty = await json("/api/work-items", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({}),
  });
  assert.equal(empty.status, 400);
  assert.match(empty.body.error, /case/i);

  const noOwner = await json("/api/work-items", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({case_key: "69946550"}),
  });
  assert.equal(noOwner.status, 400);
  assert.match(noOwner.body.error, /owner/i);
});

test("POST /api/work-items/:id/proof and close validate the note", async () => {
  const proof = await json("/api/work-items/1/proof", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({}),
  });
  // Without a database the body check comes first, so a missing note is still a 400.
  assert.equal(proof.status, 400);
  assert.match(proof.body.error, /note/i);

  const close = await json("/api/work-items/1/close", {method: "POST"});
  assert.equal(close.status, 503);
});

test("GET /api/history needs a case key", async () => {
  const {status, body} = await json("/api/history");
  assert.equal(status, 400);
  assert.match(body.error, /case key/i);
});

test("unknown API paths answer a short JSON 404", async () => {
  const {status, body} = await json("/api/nope");
  assert.equal(status, 404);
  assert.match(body.error, /No such endpoint/);
});
