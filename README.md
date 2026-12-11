# Hotspot 311

A dashboard for a city operations team. It shows where 311 service requests are
piling up, by borough and by problem type. The team can open the real rows behind
any number, take a case, add proof of the work, and close it.

Plain HTML, CSS and JavaScript on the page. No framework, no build step.
Node with `express` and `pg` on the server. The page reads `data/requests.csv`
alone when there is no server or no database.

## Run it

```sh
npm install
npm start
```

Open http://localhost:3000. The page opens on the sample file at once.
Set `DATABASE_URL` to read counts from Postgres instead.

No server at all: serve the folder with any static file server.
For example `python -m http.server 8000`. The page then works from the CSV.

## Screens

| Part | What it does |
| --- | --- |
| P1 | Answer line at the top, computed from the current data and filter. |
| P2 | Ranked borough list: open count, share of rows, largest problem. |
| P3 | Ranked problem list: top ten, then show all. |
| P4 | Borough map, darker for more. Click a shape to filter. |
| P5 | Drill down: the real rows behind any number. The count always matches. |
| P6 | Live feed button. 15 second limit. The sample stays on screen on failure. |
| P7 | Every chart shows its row count. Borough counts add up to the row count. |

Every chart panel shows its row count. Every count, ranking row, map shape and
day bar opens the rows behind it. The answer line is computed on every change.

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
a new extract.

## Endpoints

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/health` | Server is up; `db` says whether the database answers. |
| POST | `/api/seed` | Load `data/requests.csv` with upsert on the key. |
| GET | `/api/summary` | Counts by borough, problem and day, plus open/closed and median close. |
| GET | `/api/cases` | Filtered rows, paged. `limit`, `offset`, `sort`. |
| GET | `/api/cases/:key` | One case with its work items, proofs and history. |
| POST | `/api/work-items` | Take a case: `case_key`, `owner`, `due`, `opened_by`. |
| PATCH | `/api/work-items/:id` | Change owner, state or due date. |
| POST | `/api/work-items/:id/proof` | Add a proof note. |
| POST | `/api/work-items/:id/close` | Close the work item. 400 without a proof. |
| GET | `/api/history?case=KEY` | History for one case, newest first. |

Filters on `/api/summary` and `/api/cases`: `borough`, `problem`,
`status` (`open` or `closed`), `day` (`YYYY-MM-DD`).

## Deploy on a free host

The app is one Node service. Steps for Render (Railway and Fly work the same way):

1. Make a free Postgres database (Neon is a good free pick). Copy the connection
   string. It looks like `postgres://user:pass@host/db?sslmode=require`.
2. In Render: **New → Web Service**, pick this repository, branch `main`.
3. Build command: `npm install`. Start command: `npm start`.
4. Environment variable: `DATABASE_URL` = the string from step 1.
   Do not commit it. The service sets `PORT` itself; the app reads `process.env.PORT`.
5. Deploy, then open `https://<your-app>/api/health`. It must say `"db": true`.
6. Seed once, from the Render shell: `npm run seed`.
   Or run `curl -X POST https://<your-app>/api/seed`.
7. Open `https://<your-app>/`. The source line should say the database is connected.

Without `DATABASE_URL` the same deploy still works: the page reads the bundled CSV.

## Tests

```sh
npm test
```

- `tests/screens.test.js` — one check for each screen P1 to P7, and the six
  known number bugs.
- `tests/api.test.js` — each endpoint with no database, and the served page.
- `tests/db.test.js` — a real Postgres for the seed, SQL counts, cases and the
  full desk flow. It starts an embedded Postgres from `embedded-postgres`
  (a dev dependency). No cloud account is needed.

## Data limits

- The sample holds 8,000 rows: the first 2,000 requests from 4, 12, 21 and
  30 August 2026. It is an early slice of each day, not a full day.
- Sample dates are US style (`08/04/2026 12:00:14 AM`). The live feed sends ISO.
  Both are read as month first.
- A row with no close date is open. It is not zero hours. The mean and median
  close time use closed rows only.
- `UNSPECIFIED` becomes `Unknown`. It shows last in the list and is not drawn on
  the map, so the map does not claim a borough that is not there.
- The sample has no coordinates. The map uses fixed borough shapes as a guide,
  not street geography. No pins are drawn.
- The live feed has no key and allows cross-origin reads. It is asked for the
  5,000 newest requests. Live rows are not written to the database.
- Times are read as UTC. The city feed and the sample are both shown in UTC.

## Known gaps

- There is no sign-in and no role check. The two roles (Desk Officer and
  Supervisor) are not built.
- The age view, the week-by-week repeat view and the supervisor view are not built.
- The live feed is not saved to Postgres.
- The three teammate files `counts.js`, `csv.js` and `charts.js` are unchanged.
  The page uses `normalize.js`, `summary.js` and `visuals.js` for correct numbers.
  The exact changes those files still need are listed in the build note.
