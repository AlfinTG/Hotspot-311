// ALF-36: safe headers, a write rate limit, and no stack trace to the page.
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATABASE_URL = "postgres://postgres:postgres@127.0.0.1:1/hotspot";

const {createApp} = await import("../server/index.js");

const app = createApp({writeLimit: 3, writeWindowMs: 60_000});
const server = await new Promise(resolve => {
  const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
});
const base = "http://127.0.0.1:" + server.address().port;

test.after(() => new Promise(resolve => server.close(resolve)));

test("ALF-36 safe headers are on the page and on the API", async () => {
  for (const pathname of ["/", "/api/health"]) {
    const response = await fetch(base + pathname);
    assert.ok(response.headers.get("content-security-policy")?.includes("default-src 'self'"), pathname);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff", pathname);
    assert.equal(response.headers.get("x-frame-options"), "DENY", pathname);
    assert.equal(response.headers.get("referrer-policy"), "same-origin", pathname);
    assert.equal(response.headers.get("x-powered-by"), null, pathname);
  }
});

test("ALF-36 the policy lets the page load its map library and tiles", async () => {
  const response = await fetch(base + "/");
  const policy = response.headers.get("content-security-policy") || "";
  assert.ok(policy.includes("https://unpkg.com"), "unpkg is allowed");
  assert.ok(policy.includes("maplibre.org"), "map tiles are allowed");
  assert.ok(policy.includes("data.cityofnewyork.us"), "the open feed is allowed");
});

test("ALF-36 a burst of writes is refused with one plain line", async () => {
  const body = JSON.stringify({key: "test", owner: "Desk officer"});
  const statuses = [];
  for (let index = 0; index < 5; index += 1) {
    const response = await fetch(base + "/api/work-items", {
      method: "POST",
      headers: {"content-type": "application/json"},
      body,
    });
    statuses.push(response.status);
    if (response.status === 429) {
      assert.equal(response.headers.get("retry-after") !== null, true);
      const payload = await response.json();
      assert.match(payload.error, /Too many writes/);
    }
  }
  assert.ok(statuses.includes(429), "the limit answered: " + statuses.join(","));
});

test("ALF-36 no stack trace reaches the page", async () => {
  const response = await fetch(base + "/api/summary");
  const text = await response.text();
  assert.equal(response.status, 503);
  assert.ok(!/at .*\.js:\d+/.test(text), "no stack frame in the answer");
  assert.equal(JSON.parse(text).error, "The database is not connected.");
});
