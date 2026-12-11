import test from "node:test";
import assert from "node:assert/strict";
import { readRequests } from "../csv.js";
import { prepare, byBorough, distinct, daily } from "../counts.js";
import { boroughChart, dayChart } from "../charts.js";

function installMockDocument() {
  function makeNode(tag) {
    const node = {
      tagName: tag,
      attrs: {},
      children: [],
      textContent: "",
      className: "",
      setAttribute(k, v) { this.attrs[k] = String(v); },
      append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = [...items]; },
    };
    return node;
  }
  globalThis.document = {
    createElementNS(_ns, tag) { return makeNode(tag); },
    createElement(tag) { return makeNode(tag); },
  };
  return makeNode("div");
}

test("D04/R10: boroughChart uses zero baseline so 100 and 80 have width ratio 0.8", () => {
  const target = installMockDocument();
  boroughChart(target, [["BROOKLYN", 100], ["QUEENS", 80]]);
  const svg = target.children[0];
  const rects = svg.children.filter(c => c.tagName === "rect");
  assert.equal(rects.length, 2);
  const w100 = Number(rects[0].attrs.width);
  const w80 = Number(rects[1].attrs.width);
  assert.ok(Math.abs(w80 / w100 - 0.8) < 1e-9, `Expected 0.8 ratio, got ${w80 / w100}`);

  const axisTexts = svg.children.filter(c => c.tagName === "text" && c.attrs["text-anchor"] === "middle");
  assert.equal(axisTexts[0].textContent, "0");
});

test("D04: boroughChart handles zero-count and single-borough safely without NaN", () => {
  const target = installMockDocument();
  boroughChart(target, [["BROOKLYN", 0]]);
  const svg = target.children[0];
  const rect = svg.children.find(c => c.tagName === "rect");
  assert.equal(Number(rect.attrs.width), 0);
  assert.ok(Number.isFinite(Number(rect.attrs.width)));
});

test("D05/R11: blank and mixed-case unspecified boroughs normalize to UNSPECIFIED and reconcile", () => {
  const csv = [
    "Unique Key,Created Date,Closed Date,Agency,Complaint Type,Borough,Status",
    "1,8/12/2026 09:00:00 AM,,T,Noise,,Open",
    "2,8/12/2026 09:00:00 AM,,T,Noise,Unspecified,Open",
    "3,8/12/2026 09:00:00 AM,,T,Noise,  unspecified ,Open",
    "4,8/12/2026 09:00:00 AM,,T,Noise,BROOKLYN,Open",
  ].join("\n");
  const rows = prepare(readRequests(csv));
  const grouped = byBorough(rows);
  const totalGrouped = grouped.reduce((sum, [, count]) => sum + count, 0);
  assert.equal(totalGrouped, rows.length);
  assert.deepEqual(grouped, [["UNSPECIFIED", 3], ["BROOKLYN", 1]]);
  assert.deepEqual(distinct(rows, "borough"), ["BROOKLYN", "UNSPECIFIED"]);
});

test("D08: dayChart handles zero-count entries without NaN and discloses >20 day truncation", () => {
  const target = installMockDocument();
  dayChart(target, [["2026-08-04", 0]]);
  let svg = target.children[0];
  let rect = svg.children.find(c => c.tagName === "rect");
  assert.ok(Number.isFinite(Number(rect.attrs.height)));
  assert.equal(Number(rect.attrs.height), 0);

  const manyDays = Array.from({ length: 25 }, (_, i) => [
    `2026-08-${String(i + 1).padStart(2, "0")}`,
    i + 1,
  ]);
  dayChart(target, manyDays);
  svg = target.children[0];
  const rects = svg.children.filter(c => c.tagName === "rect");
  assert.equal(rects.length, 20);
  assert.match(svg.attrs["aria-label"], /latest 20 of 25/i);
});

test("D08: daily() omits invalid dates and sorts valid dates chronologically", () => {
  const csv = [
    "Unique Key,Created Date,Closed Date,Agency,Complaint Type,Borough,Status",
    "1,8/30/2026 09:00:00 AM,,T,Noise,BROOKLYN,Open",
    "2,bad-date,,T,Noise,BROOKLYN,Open",
    "3,8/04/2026 09:00:00 AM,,T,Noise,BROOKLYN,Open",
  ].join("\n");
  const rows = prepare(readRequests(csv));
  assert.deepEqual(daily(rows), [
    ["2026-08-04", 1],
    ["2026-08-30", 1],
  ]);
});
