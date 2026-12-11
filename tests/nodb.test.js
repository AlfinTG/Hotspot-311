// PART B: the database is down (not just missing). The server still starts and
// still serves the page and the CSV. Only the desk answers one plain line.
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:1/hotspot";

const {createApp} = await import("../server/index.js");

const app = createApp();
const server = await new Promise(resolve => {
  const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
});
const base = "http://127.0.0.1:" + server.address().port;

test.after(() => new Promise(resolve => server.close(resolve)));

test("PART B the page and the CSV answer while the database is down", async () => {
  for (const pathname of ["/", "/style.css", "/data/requests.csv"]) {
    const response = await fetch(base + pathname);
    assert.equal(response.status, 200, pathname + " still answers");
  }
});

test("PART B health says db false when the database does not answer", async () => {
  const response = await fetch(base + "/api/health");
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.db, false);
  assert.equal(typeof body.db, "boolean");
});

test("PART B the desk answers one plain line, never a stack trace", async () => {
  const response = await fetch(base + "/api/summary");
  const body = await response.json();
  assert.equal(response.status, 503);
  assert.equal(body.error, "The database is not connected.");
});
