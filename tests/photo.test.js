import test, {before, after} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

let EmbeddedPostgres = null;
try {
  EmbeddedPostgres = (await import("embedded-postgres")).default;
} catch {
  EmbeddedPostgres = null;
}
const skip = EmbeddedPostgres ? false : "embedded-postgres is not installed. Run npm install.";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2foAAAAASUVORK5CYII=";

let pgServer = null;
let pgDir = "";
let httpServer = null;
let base = "";

async function call(pathname, options) {
  const response = await fetch(base + pathname, options);
  const body = await response.json().catch(() => null);
  return {status: response.status, body};
}

before(async () => {
  if (!EmbeddedPostgres) return;
  const port = 57100 + Math.floor(Math.random() * 500);
  pgDir = await fs.mkdtemp(path.join(os.tmpdir(), "hotspot311-photo-"));
  pgServer = new EmbeddedPostgres({databaseDir: pgDir, user: "postgres", password: "postgres", port, persistent: true});
  await pgServer.initialise();
  await pgServer.start();
  await pgServer.createDatabase("hotspot");
  process.env.DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:" + port + "/hotspot";

  const {createApp} = await import("../server/index.js");
  const app = createApp();
  await new Promise(resolve => { httpServer = app.listen(0, "127.0.0.1", resolve); });
  base = "http://127.0.0.1:" + httpServer.address().port;

  const {DATA_FILE} = await import("../server/seed.js");
  const originalCsv = await fs.readFile(DATA_FILE, "utf8");
  globalThis.__originalCsv = originalCsv;
  globalThis.__dataFile = DATA_FILE;
  await fetch(base + "/api/seed", {method: "POST"});
});

after(async () => {
  if (httpServer) await new Promise(resolve => httpServer.close(resolve));
  const {closePool} = await import("../server/db.js");
  await closePool();
  if (globalThis.__originalCsv) await fs.writeFile(globalThis.__dataFile, globalThis.__originalCsv, "utf8");
  if (pgServer) await pgServer.stop();
  if (pgDir) await fs.rm(pgDir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}).catch(() => {});
});

test("photo no-key path returns fallback", {skip}, async () => {
  delete process.env.GEMINI_API_KEY;
  const {status, body} = await call("/api/analyze-photo", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({image: "data:image/png;base64," + PNG_B64}),
  });
  assert.equal(status, 503);
  assert.equal(body.fallback, true);
});

test("photo model failure returns fallback", {skip}, async () => {
  process.env.GEMINI_API_KEY = "test-key";
  const originalFetch = globalThis.fetch;
  // mock fetch for Gemini only: throw
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("generativelanguage")) throw new Error("boom");
    return originalFetch(url, opts);
  };
  const {status, body} = await call("/api/analyze-photo", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({image: "data:image/png;base64," + PNG_B64}),
  });
  globalThis.fetch = originalFetch;
  assert.equal(status, 502);
  assert.equal(body.fallback, true);
});

test("photo bad JSON returns fallback", {skip}, async () => {
  process.env.GEMINI_API_KEY = "test-key";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("generativelanguage")) {
      return {ok: true, json: async () => ({candidates: [{content: {parts: [{text: "not json"}]}}]})};
    }
    return originalFetch(url, opts);
  };
  const {status, body} = await call("/api/analyze-photo", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({image: "data:image/png;base64," + PNG_B64}),
  });
  globalThis.fetch = originalFetch;
  assert.equal(status, 502);
  assert.equal(body.fallback, true);
});

test("photo not a city problem returns other", {skip}, async () => {
  process.env.GEMINI_API_KEY = "test-key";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes("generativelanguage")) {
      return {ok: true, json: async () => ({candidates: [{content: {parts: [{text: JSON.stringify({type: "other", severity: "low", sentence: "I do not see a city problem in this photo."})}]}}]})};
    }
    return originalFetch(url, opts);
  };
  const {status, body} = await call("/api/analyze-photo", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({image: "data:image/png;base64," + PNG_B64}),
  });
  globalThis.fetch = originalFetch;
  assert.equal(status, 200);
  assert.equal(body.type, "other");
  assert.match(body.sentence, /city problem/);
});

test("photo not an image is rejected", {skip}, async () => {
  process.env.GEMINI_API_KEY = "test-key";
  const {status, body} = await call("/api/analyze-photo", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({image: "data:text/plain;base64," + Buffer.from("hello").toString("base64")}),
  });
  assert.equal(status, 400);
  assert.match(body.error, /not an image/);
});

test("new complaint shows at once in queue", {skip}, async () => {
  const {status, body} = await call("/api/complaints", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({borough: "Manhattan", problem: "Graffiti", description: "painted wall", latitude: 40.73, longitude: -73.99}),
  });
  assert.equal(status, 201);
  assert.ok(body.case);
  assert.equal(body.case.latitude, 40.73);
  const q = await call("/api/cases?limit=5");
  assert.ok(q.body.rows.some(r => r.key === body.key));
});
