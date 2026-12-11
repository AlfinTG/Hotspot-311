import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readRequests } from "../csv.js";
import { prepare, daily, meanElapsed } from "../counts.js";

const SYNTHETIC_CSV = `Unique Key,Created Date,Closed Date,Agency,Complaint Type,Borough,Status
001,8/12/2026 09:00:00 AM,8/12/2026 07:00:00 PM,TEST,Noise,BROOKLYN,Closed
002,8/21/2026 09:00:00 AM,8/22/2026 05:00:00 AM,TEST,Noise,QUEENS,Closed
003,8/30/2026 09:00:00 AM,8/31/2026 03:00:00 PM,TEST,Water,BROOKLYN,Closed
004,8/4/2026 09:00:00 AM,,TEST,Water,UNSPECIFIED,Open
`;

test("D01/R01: synthetic CSV parses all four August 2026 dates consistently", () => {
  const rows = prepare(readRequests(SYNTHETIC_CSV));
  assert.equal(rows.length, 4);
  assert.deepEqual(daily(rows), [
    ["2026-08-04", 1],
    ["2026-08-12", 1],
    ["2026-08-21", 1],
    ["2026-08-30", 1],
  ]);
  for (const row of rows) {
    assert.ok(Number.isFinite(row.createdStamp));
    assert.equal(row.day, new Date(row.createdStamp).toISOString().slice(0, 10));
  }
});

test("D01/R02-R04: 12AM/12PM, leap day, ISO, and impossible dates", () => {
  const csv = [
    "Unique Key,Created Date,Closed Date,Agency,Complaint Type,Borough,Status",
    "a1,8/12/2026 12:00:00 AM,8/12/2026 12:00:00 PM,T,N,BRONX,Closed",
    "a2,2/29/2024 01:00:00 PM,2/29/2024 02:00:00 PM,T,N,BRONX,Closed",
    "a3,2/29/2026 01:00:00 PM,,T,N,BRONX,Open",
    "a4,2026-08-15T10:00:00,2026-08-15T12:30:00,T,N,BRONX,Closed",
    "a5,13/01/2026 01:00:00 PM,,T,N,BRONX,Open",
    "a6,8/32/2026 01:00:00 PM,,T,N,BRONX,Open",
  ].join("\n");
  const rows = prepare(readRequests(csv));

  assert.equal(new Date(rows[0].createdStamp).toISOString(), "2026-08-12T00:00:00.000Z");
  assert.equal(rows[0].elapsed, 12);

  assert.equal(rows[1].day, "2024-02-29");
  assert.equal(rows[1].elapsed, 1);

  assert.equal(rows[2].createdStamp, null);
  assert.equal(rows[2].day, "");

  assert.equal(rows[3].day, "2026-08-15");
  assert.equal(rows[3].elapsed, 2.5);

  assert.equal(rows[4].createdStamp, null);
  assert.equal(rows[4].day, "");
  assert.equal(rows[5].createdStamp, null);
  assert.equal(rows[5].day, "");
});

test("D02/R05-R07: missing, invalid, negative, and genuine zero durations", () => {
  const csv = [
    "Unique Key,Created Date,Closed Date,Agency,Complaint Type,Borough,Status",
    "b1,8/12/2026 09:00:00 AM,,T,N,BRONX,Open",
    "b2,8/12/2026 09:00:00 AM,not-a-date,T,N,BRONX,Open",
    "b3,bad-start,8/12/2026 10:00:00 AM,T,N,BRONX,Closed",
    "b4,8/12/2026 10:00:00 AM,8/12/2026 08:00:00 AM,T,N,BRONX,Closed",
    "b5,8/12/2026 09:00:00 AM,8/12/2026 09:00:00 AM,T,N,BRONX,Closed",
  ].join("\n");
  const rows = prepare(readRequests(csv));

  assert.equal(rows[0].elapsed, null);
  assert.equal(rows[1].elapsed, null);
  assert.equal(rows[2].elapsed, null);
  assert.equal(rows[3].elapsed, null);
  assert.equal(rows[4].elapsed, 0);
});

test("D03/R08-R09: meanElapsed excludes null/negative and returns null when none eligible", () => {
  const rows = prepare(readRequests(SYNTHETIC_CSV));
  assert.equal(meanElapsed(rows), 20);

  const brooklyn = rows.filter(r => r.borough === "BROOKLYN");
  assert.equal(meanElapsed(brooklyn), 20);

  const noise = rows.filter(r => r.problem === "Noise");
  assert.equal(meanElapsed(noise), 15);

  const unresolvedOnly = rows.filter(r => r.borough === "UNSPECIFIED");
  assert.equal(meanElapsed(unresolvedOnly), null);
});

test("D01-D03 sample reconciliation: data/requests.csv matches Python oracle", () => {
  const text = fs.readFileSync(new URL("../data/requests.csv", import.meta.url), "utf8");
  const rows = prepare(readRequests(text));
  assert.equal(rows.length, 8000);
  assert.deepEqual(daily(rows), [
    ["2026-08-04", 2000],
    ["2026-08-12", 2000],
    ["2026-08-21", 2000],
    ["2026-08-30", 2000],
  ]);
  const eligible = rows.filter(r => r.elapsed !== null);
  assert.equal(eligible.length, 7732);
  assert.ok(Math.abs(meanElapsed(rows) - 102.4383) < 0.001);
});
