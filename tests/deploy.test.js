// PART C and PART D: the deploy blueprint and the page head.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = name => fs.readFile(path.resolve(here, "..", name), "utf8");

test("PART C render.yaml declares one free Node web service", async () => {
  const yaml = await read("render.yaml");
  assert.match(yaml, /type: web/);
  assert.match(yaml, /runtime: node/);
  assert.match(yaml, /branch: main/);
  assert.match(yaml, /plan: free/);
  assert.match(yaml, /buildCommand: npm install/);
  assert.match(yaml, /startCommand: npm start/);
  assert.match(yaml, /healthCheckPath: \/api\/health/);
  assert.match(yaml, /key: DATABASE_URL/);
  assert.match(yaml, /sync: false/);
  assert.equal(/postgres(ql)?:\/\//.test(yaml), false, "no secret in the repo");
});

test("PART C HOW-DEPLOY names the six steps in plain words", async () => {
  const page = await read("HOW-DEPLOY.md");
  for (const step of ["GitHub", "Blueprint", "DATABASE_URL", "Connect", "Apply", "health", "sleep"]) {
    assert.ok(page.includes(step), "the page mentions " + step);
  }
});

test("PART D the page has a title, a description, a favicon and correct tags", async () => {
  const page = await read("index.html");
  assert.match(page, /<html lang="en">/);
  assert.match(page, /name="viewport" content="width=device-width, initial-scale=1"/);
  assert.match(page, /<title>Hotspot 311 — City Overview<\/title>/);
  assert.match(page, /name="description" content="Hotspot 311/);
  assert.match(page, /rel="icon" type="image\/svg\+xml" href="favicon.svg"/);
  const favicon = await read("favicon.svg");
  assert.match(favicon, /<svg/);
});

test("PART D the saved theme is read before the stylesheet loads", async () => {
  const page = await read("index.html");
  const script = page.indexOf('localStorage.getItem("hotspot-theme")');
  const sheet = page.indexOf('href="style.css"');
  assert.ok(script > 0, "the head has the theme script");
  assert.ok(script < sheet, "the theme is set before the first paint");
});
