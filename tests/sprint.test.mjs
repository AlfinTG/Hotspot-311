import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { createApp } from "../server/index.js";
import { DATA_FILE } from "../server/seed.js";
import { getSyncStatus, syncLiveFeed } from "../server/sync.js";
import { fetchRelatedReports } from "../live.js";

test("ALF-34: POST /api/complaints validates input, prevents duplicates, and appends public columns to CSV without private contact info", async t => {
  const originalCsv = await fs.readFile(DATA_FILE, "utf8");
  const app = createApp();
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(async () => {
    server.close();
    await fs.writeFile(DATA_FILE, originalCsv, "utf8");
  });

  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  // Validation failure
  const bad = await fetch(`${base}/api/complaints`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ borough: "", problem: "Noise", description: "Loud music" }),
  });
  assert.equal(bad.status, 400);

  // Valid submission with private name & phone
  const payload = {
    name: "Secret Citizen",
    phone: "555-999-8888",
    borough: "Brooklyn",
    problem: "Water Leak",
    description: "Hydrant leaking on corner",
  };
  const ok = await fetch(`${base}/api/complaints`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  assert.equal(ok.status, 201);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.ok(body.key.startsWith("CIT-"));
  assert.equal(body.case.borough, "Brooklyn");

  // Duplicate submission rejected
  const dup = await fetch(`${base}/api/complaints`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  assert.equal(dup.status, 409);

  // Verify CSV has new row once and does NOT contain private contact details
  const updatedCsv = await fs.readFile(DATA_FILE, "utf8");
  assert.ok(updatedCsv.includes(body.key));
  assert.ok(!updatedCsv.includes("Secret Citizen"));
  assert.ok(!updatedCsv.includes("555-999-8888"));
});

test("Phase 2: syncLiveFeed updates lastUpdatedAt on success and preserves it on failure", async () => {
  const okResult = await syncLiveFeed(async () => ({
    ok: true,
    json: async () => ([
      {
        unique_key: "S-1",
        created_date: "2026-08-30T10:00:00.000",
        complaint_type: "Noise",
        borough: "QUEENS",
        status: "Open",
      },
    ]),
  }));
  assert.equal(okResult.ok, true);
  assert.equal(okResult.fetched, 1);
  const savedTime = getSyncStatus().lastUpdatedAt;
  assert.ok(savedTime);

  const failResult = await syncLiveFeed(async () => {
    throw new Error("Network offline");
  });
  assert.equal(failResult.ok, false);
  assert.equal(getSyncStatus().lastUpdatedAt, savedTime);
});

test("Phase 3: fetchRelatedReports matches type & borough, excludes current case, and handles errors", async () => {
  const hits = await fetchRelatedReports("Noise", "Brooklyn", "K-1", async () => ({
    ok: true,
    json: async () => ([
      { unique_key: "K-1", created_date: "2026-08-30T10:00:00.000", complaint_type: "Noise", borough: "BROOKLYN", status: "Open" },
      { unique_key: "K-2", created_date: "2026-08-30T09:00:00.000", complaint_type: "Noise", borough: "BROOKLYN", status: "Closed" },
    ]),
  }));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].key, "K-2");

  await assert.rejects(
    () => fetchRelatedReports("Noise", "Brooklyn", "K-1", async () => ({ ok: false, status: 503 })),
    /503/,
  );
});
