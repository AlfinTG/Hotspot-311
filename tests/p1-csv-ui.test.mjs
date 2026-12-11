import test from "node:test";
import assert from "node:assert/strict";
import { readRequests } from "../csv.js";
import { prepare, byBorough, daily, meanElapsed } from "../counts.js";

test("D06/R12: handles BOM, CRLF, quoted commas, escaped quotes, and multiline fields", () => {
  const csv = "\uFEFFUnique Key,Created Date,Closed Date,Agency,Complaint Type,Borough,Status\r\n" +
    '001,"8/12/2026 09:00:00 AM","","NYPD","Noise, ""Loud""\nStreet",BROOKLYN,Open\r\n';
  const rows = readRequests(csv);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, "001");
  assert.equal(rows[0].problem, 'Noise, "Loud"\nStreet');
});

test("D06/R13: rejects missing columns, unclosed quotes, extra quotes, and uneven field counts", () => {
  assert.throws(() => readRequests("Unique Key,Created Date\n1,8/12/2026\n"), /Missing column/);
  assert.throws(() => readRequests('Unique Key,Created Date,Closed Date,Agency,Problem,Borough,Status\n1,2,3,4,"unclosed,6,7\n'), /never ended/);
  assert.throws(() => readRequests('Unique Key,Created Date,Closed Date,Agency,Problem,Borough,Status\n1,2,3,4,"a"b,6,7\n'), /extra quote/);
  assert.throws(() => readRequests("Unique Key,Created Date,Closed Date,Agency,Problem,Borough,Status\n1,2,3\n"), /Unexpected field count/);
});

test("D06/R14: handles empty and header-only CSV safely", () => {
  assert.deepEqual(readRequests(""), []);
  assert.deepEqual(readRequests("Unique Key,Created Date,Closed Date,Agency,Problem,Borough,Status\n"), []);
});

test("D06/R15: rejects duplicate or ambiguous required headers", () => {
  const dupHeader = "Unique Key,Created Date,Closed Date,Agency,Problem,Complaint Type,Borough,Status\n1,8/12/2026,,T,Noise,Noise,BRONX,Open\n";
  assert.throws(() => readRequests(dupHeader), /Duplicate column/i);
});

test("D06/R19: supports aliases and reordered columns while preserving leading-zero IDs", () => {
  const reordered = [
    "status,borough,complaint_type,agency,closed_date,created_date,unique_key",
    "Closed,queens,Water,DEP,8/12/2026 11:00:00 AM,8/12/2026 09:00:00 AM,00042",
  ].join("\n");
  const rows = prepare(readRequests(reordered));
  assert.equal(rows[0].id, "00042");
  assert.equal(rows[0].borough, "QUEENS");
  assert.equal(rows[0].elapsed, 2);
  assert.deepEqual(byBorough(rows), [["QUEENS", 1]]);
  assert.deepEqual(daily(rows), [["2026-08-12", 1]]);
  assert.equal(meanElapsed(rows), 2);
});
