// Seed the four tables from data/requests.csv. Safe to run again: upsert on the key.
import fs from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {readRequests} from "../csv.js";
import {normalizeCase} from "../normalize.js";
import {query, withClient, databaseConfigured} from "./db.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const DATA_FILE = path.resolve(here, "../data/requests.csv");

async function caseCount() {
  const result = await query("select count(*)::int as n from cases");
  return result.rows[0].n;
}

export async function seedFromCsv() {
  const text = await fs.readFile(DATA_FILE, "utf8");
  const cases = readRequests(text)
    .map(row => normalizeCase(row, "sample"))
    .filter(item => item.key);
  if (!cases.length) throw new Error("The sample file has no readable rows.");

  const before = await caseCount();

  await withClient(async client => {
    for (let start = 0; start < cases.length; start += 400) {
      const batch = cases.slice(start, start + 400);
      const params = [];
      const tuples = [];
      batch.forEach((item, index) => {
        const base = index * 8;
        tuples.push(
          "($" + (base + 1) + ",$" + (base + 2) + ",$" + (base + 3) + ",$" + (base + 4) +
          ",$" + (base + 5) + ",$" + (base + 6) + ",$" + (base + 7) + ",$" + (base + 8) + ")",
        );
        params.push(
          item.key,
          item.opened === null ? null : new Date(item.opened),
          item.closed === null ? null : new Date(item.closed),
          item.agency,
          item.problem,
          item.borough,
          item.status,
          "sample",
        );
      });
      await client.query(
        "insert into cases (key, opened, closed, agency, problem, borough, status, source) values " +
        tuples.join(",") +
        " on conflict (key) do update set opened = excluded.opened, closed = excluded.closed," +
        " agency = excluded.agency, problem = excluded.problem, borough = excluded.borough," +
        " status = excluded.status, source = excluded.source",
        params,
      );
    }
  });

  const after = await caseCount();
  return {read: cases.length, total: after, added: after - before};
}

const runDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (runDirectly) {
  if (!databaseConfigured()) {
    console.error("DATABASE_URL is not set. Set it, then run npm run seed again.");
    process.exit(1);
  }
  seedFromCsv()
    .then(result => {
      console.log("Seed done. Read " + result.read + " rows. Table now holds " +
        result.total + " cases (" + result.added + " new).");
      process.exit(0);
    })
    .catch(error => {
      console.error("Seed failed:", error.message);
      process.exit(1);
    });
}
