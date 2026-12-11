# Security — what this app does, and what it does not

Plain words. No claims we cannot show.

## What the server does now

- **Safe headers on every answer.** A content policy that allows only this site, the map library from unpkg, the map tiles, and the open city feed. Nothing else may load or be called. Plus `nosniff`, a same-origin referrer, no framing, and a permission policy that turns off location, camera and microphone.
- **No server note in the answer.** The `X-Powered-By` line is removed.
- **Small bodies only.** A request body is capped at 3 MB, which is one photo and a form.
- **A write limit.** 30 writes a minute per address. Reads are never limited. A refused write gets one plain line and a `Retry-After` time.
- **One plain line on failure.** 4xx answers say what was wrong. A 5xx answer says the server could not finish. A stack trace is logged on the server and never sent to the browser.
- **No database, no crash.** With `DATABASE_URL` unset the page still loads, read-only, and `/api/health` says `db: false`.
- **Values go in as values.** Every query passes its input as a parameter, never as a joined string. User text is escaped before it reaches a screen.
- **Secrets stay out.** `DATABASE_URL` and `GITHUB_TOKEN` live in the project secrets, are never printed, and are never in the page.

Tests: `tests/security.test.js`.

## What this app does not have

- **No sign in.** Anyone who opens the link can read the page. Writes need the server, but there is no person behind a write. For a demo that is honest; for a city it is not enough.
- **No audit log of who changed what.** Each case keeps its own history, but not who a person was.
- **No encrypted backups.** Data lives in one Neon database.
- **No email or SMS verification** of a citizen complaint.
- **No per-user limits.** The write limit is per address.

## What a real city would add before launch

1. Sign in with a city account, and two roles: desk officer and supervisor.
2. An audit log: who changed which case, when, and from where.
3. Rate limits per person, not per address, and a queue for bursts.
4. Encrypted backups, with a tested restore.
5. A review step for citizen complaints, so one person cannot flood the desk.
6. A public note about what data is stored and for how long.
