import test, {after, before} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let EmbeddedPostgres = null;
try { EmbeddedPostgres = (await import("embedded-postgres")).default; } catch {}
const skip = EmbeddedPostgres ? false : "embedded-postgres is not installed. Run npm install.";
let pgServer; let httpServer; let base = "";
const password = "A long unique passphrase";

async function request(pathname, options = {}) {
  const response = await fetch(base + pathname, options);
  return {status: response.status, body: await response.json().catch(() => null), response};
}
async function citizen(email) {
  await request("/api/v2/auth/citizens/register", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email, password})});
  const login = await request("/api/v2/auth/login", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email, password, portal: "citizen"})});
  return {cookie: login.response.headers.get("set-cookie"), csrf: login.body.csrfToken};
}

before(async () => {
  if (!EmbeddedPostgres) return;
  const port = 57800 + Math.floor(Math.random() * 100);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "hotspot311-citizen-"));
  pgServer = new EmbeddedPostgres({databaseDir: directory, user: "postgres", password: "postgres", port, persistent: false});
  await pgServer.initialise(); await pgServer.start(); await pgServer.createDatabase("hotspot");
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/hotspot`;
  const {createApp} = await import("../server/index.js"); const app = createApp();
  await new Promise(resolve => { httpServer = app.listen(0, "127.0.0.1", resolve); }); base = `http://127.0.0.1:${httpServer.address().port}`;
});
after(async () => { if (httpServer) await new Promise(resolve => httpServer.close(resolve)); const {closePool} = await import("../server/db.js"); await closePool(); if (pgServer) await pgServer.stop(); });

test("citizens submit idempotently and cannot read another citizen's complaint", {skip}, async () => {
  const first = await citizen("first@example.test");
  const headers = {"content-type": "application/json", cookie: first.cookie, "x-csrf-token": first.csrf, "idempotency-key": "first-submission-1"};
  const payload = {category: "Roads & lighting", area: "Ward 4", description: "Street lamp has been out for three days."};
  const created = await request("/api/v2/citizen/complaints", {method: "POST", headers, body: JSON.stringify(payload)});
  assert.equal(created.status, 201); assert.equal(created.body.complaint.status, "SUBMITTED");
  const replay = await request("/api/v2/citizen/complaints", {method: "POST", headers, body: JSON.stringify(payload)});
  assert.equal(replay.status, 200); assert.equal(replay.body.complaint.reference, created.body.complaint.reference);
  const dashboard = await request("/api/v2/citizen/dashboard", {headers: {cookie: first.cookie}});
  assert.equal(dashboard.body.stats.total, 1);
  const second = await citizen("second@example.test");
  const forbidden = await request(`/api/v2/citizen/complaints/${created.body.complaint.reference}`, {headers: {cookie: second.cookie}});
  assert.equal(forbidden.status, 404);
});
