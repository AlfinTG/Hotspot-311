# Hotspot 311

A dark city operations screen for a 311 service-request desk. It shows where
requests are piling up, by borough, problem type and age. A clerk can open the
real rows behind any number, take a case, add proof of the work, and close it.

Plain HTML, CSS and JavaScript on the page. No framework, no build step.
Node with `express` and `pg` on the server. The page reads `data/requests.csv`
alone when there is no server or no database.

## Run it

```sh
npm install
npm start
```

Open http://localhost:3000. The page opens on the sample file at once.
Set `DATABASE_URL` to read counts, the queue and the desk from Postgres.

No server at all: serve the folder with any static file server, for example
`python -m http.server 8000`. The page then works from the CSV.

## India

The live feed is New York 311 because it is open and free. Indian city complaint
data is not public, so we ship a labelled Indian sample to show the same screen
for an Indian city. `data/requests-india.csv` holds 400 requests for the fictional
city of Nagar: 12 wards, 6 complaint types, and a few rows with Hindi or Marathi
case text. Use **Load Indian sample** in the toolbar. The screen then shows
"Sample data — fictional city". The New York feed stays the default. Hindi and
Marathi case text shows in the original with an English line under it, from a
fixed small dictionary in `i18n.js`. A real city would call a translation
service here.

## The screen

- **Five cards, one row.** Open cases, past due, no owner, closed on the last
  day in the file, and median age of open cases. All are computed. Past due and
  no owner need the database; they show a dash and "Desk offline" without it.
  The file has no air-quality, traffic or energy data, so the screen does not
  show those.
- **Map beside the work queue.** Borough shapes in one green ramp, five steps,
  darkest is most open. Click a shape to filter. The queue puts past due first,
  then cases with no owner, then the oldest. Past due rows get a red left edge,
  and nothing else on the screen is red.
- **Three quiet charts.** Open cases by borough, by problem type (top ten, then
  show all), and by age band (0–2, 3–7, 8–30, over 30 days). All are clickable.
- **One search** in the top bar reads the case key, problem, agency and borough.
- The reference day for "closed" and "age" is the newest row in the file, shown
  on the screen. The sample ends on 30 August 2026. No date is invented.

Every number opens its rows. Every panel shows its row count. The answer line
under the cards is computed on every filter change.

## Set the database

1. Make a free Postgres database (Neon, Supabase, Railway, Render). Copy the
   connection string. Keep `?sslmode=require` if the host gives it.
2. Put it in the environment as `DATABASE_URL`. Do not put it in a file in this repo.
3. Create the tables and load the sample:

```sh
export DATABASE_URL="postgres://..."
npm run seed
npm start
```

`npm run seed` reads `data/requests.csv` and upserts on the case key. You can run
it again; it does not duplicate rows. The server creates the four tables on first
use: `cases`, `work_items`, `proof`, `history`.

The desk writes records:

- Take a case: owner, due date, who opened it.
- Add a proof note.
- Close the work item. A close without a proof note answers 400 with a plain line.
  Every close writes a history row with the old state, the new state, the note,
  who did it, and when.
- History is per case, newest first.

The server never changes the imported `cases` rows. Closing a work item records
the work; the source row stays as the city sent it. Run the seed again to bring in
a new extract. A due date before the reference day counts as past due.

## Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/health` | Server is up; `db` says whether the database answers. |
| POST | `/api/seed` | Load `data/requests.csv` with upsert on the key. |
| GET | `/api/summary` | Counts, five-card figures, age bands, days, open and closed. |
| GET | `/api/cases` | Filtered rows, paged. `limit`, `offset`, `sort`. |
| GET | `/api/cases/:key` | One case with its work items, proofs and history. |
| GET | `/api/queue` | Up to 20 open cases for the work queue, past due first. |
| POST | `/api/work-items` | Take a case: `case_key`, `owner`, `due`, `opened_by`. |
| PATCH | `/api/work-items/:id` | Change owner, state or due date. |
| POST | `/api/work-items/:id/proof` | Add a proof note. |
| POST | `/api/work-items/:id/close` | Close the work item. 400 without a proof. |
| GET | `/api/history?case=KEY` | History for one case, newest first. |

Filters on `/api/summary`, `/api/cases` and `/api/queue`: `borough`, `problem`,
`status` (`open` or `closed`), `q` (search), `age` (`0-2`, `3-7`, `8-30`,
`30+`), `owner` (`none`), `due` (`past`), `closedDay` (`YYYY-MM-DD`).

## Deploy on a free host

The app is one Node service. Steps for Render (Railway and Fly work the same way):

1. Make a free Postgres database (Neon is a good free pick). Copy the connection
   string. It looks like `postgres://user:pass@host/db?sslmode=require`.
2. In Render: **New → Web Service**, pick this repository, branch `main`.
3. Build command: `npm install`. Start command: `npm start`.
4. Environment variable: `DATABASE_URL` = the string from step 1.
   Do not commit it. The service sets `PORT`; the app reads `process.env.PORT`.
5. Deploy, then open `https://<your-app>/api/health`. It must say `"db": true`.
6. Seed once, from the Render shell: `npm run seed`.
   Or run `curl -X POST https://<your-app>/api/seed`.
7. Open `https://<your-app>/`. The source line should say the database is connected.

Without `DATABASE_URL` the same deploy still works: the page reads the bundled CSV.

## Tests

```sh
npm test
```

50 tests, all passing:

- `tests/screens.test.js` — each screen P1 to P7, the five cards, and the known
  number bugs.
- `tests/p0.test.mjs`, `tests/p1-charts.test.mjs`, `tests/p1-csv-ui.test.mjs` —
  Arijit's date, closure, chart and CSV tests.
- `tests/api.test.js` — each endpoint with no database, and the served page.
- `tests/db.test.js` — a real Postgres for the seed, SQL counts, the five cards,
  the queue, cases and the full desk flow. It starts an embedded Postgres from
  `embedded-postgres` (a dev dependency). No cloud account is needed.

## Data limits

- The sample holds 8,000 rows: the first 2,000 requests from 4, 12, 21 and
  30 August 2026. It is an early slice of each day, not a full day.
- Sample dates are US style (`08/04/2026 12:00:14 AM`). The live feed sends ISO.
  Both are read month first.
- A row with no close date is open. It is not zero hours. Mean and median close
  time use closed rows only.
- `UNSPECIFIED` becomes `Unknown`. It is left off the map and the ranked list, so
  the screen does not claim a borough that is not there.
- The sample has no coordinates. The map uses fixed borough shapes as a guide,
  not street geography. No pins are drawn.
- The live feed has no key and allows cross-origin reads. It is asked for the
  5,000 newest requests. Live rows are not written to the database.
- Times are read as UTC. The city feed and the sample are both shown in UTC.

## Known gaps & recent integrations

- **Citizen submission (`#/submit`, `POST /api/complaints`):** Appends public fields (`Unique Key, Created Date, Closed Date, Agency, Problem, Borough, Status`) to `data/requests.csv` and inserts into Postgres when `DATABASE_URL` is configured. Optional contact details (`Name`, `Phone`) are never written to `data/requests.csv` or exposed on the public map.
- **Automatic live sync (`server/sync.js`, `POST /api/sync`, `GET /api/sync/status`):** Runs every 2 minutes while the server is running and via **Update now**; deduplicates on `cases.key` when `DATABASE_URL` is configured, preserving citizen-submitted records.
- **Related reports (`Find related reports` in the case desk):** Currently queries the authorized NYC Open Data feed (`erm2-nwe9.json`) only, matching complaint type and area; additional municipal sources would require authorized integrations.
- There is no sign-in and no role check (`Desk Officer` / `Supervisor` roles and `ALF-9` week-by-week repeat view are deferred).
- A case can have more than one work item. The desk shows all of them; the queue shows the latest.
