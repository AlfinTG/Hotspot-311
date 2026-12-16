# Hotspot 311 V2 architecture

## Verified baseline

Hotspot 311 is a single Node 18+ service using Express and PostgreSQL (`pg`). It serves a plain JavaScript, hash-routed single-page application from the repository root. There is no frontend build step or framework.

- `server/index.js` installs headers, JSON parsing, a write limiter, `/api`, and static-file hosting.
- `server/api.js` contains the existing REST endpoints.
- `server/db.js` lazily creates the current `cases`, `work_items`, `proof`, and `history` tables when `DATABASE_URL` is configured.
- The browser controller is `board.js`; routes are in `router.js`; MapLibre is loaded from unpkg and has an SVG fallback.
- `data/requests.csv` is the offline/sample source. `server/seed.js` imports it and `server/sync.js` syncs NYC Open Data when a database is configured.

The existing application is a government-oriented operations desk, but it currently has no real authentication or authorization. The landing-page login modal is presentation-only; no authentication endpoint, user table, or session exists.

## V2 target shape

Keep one Express service and one PostgreSQL database. Add modules rather than replacing the current desk:

```
public landing
  ├─ citizen portal (separate browser routes and API namespace)
  └─ government portal (existing desk, access-controlled)
                 │
          shared Express service
  ├─ auth/session/CSRF middleware
  ├─ citizen API
  ├─ government API
  ├─ existing read, sync, import, map, triage APIs
  └─ private evidence delivery
                 │
             PostgreSQL
  ├─ legacy imported cases/work items/proof/history
  └─ V2 users, complaints, assignments, evidence, audit, notifications
```

New citizen complaints will be transactional database records and will be projected into the existing government queue through compatibility queries/adapters. Imported CSV and NYC records remain external/imported records; they do not become citizen-owned records. This avoids two conflicting sources of truth and avoids modifying historical rows.

## Preservation rules

- Preserve the current government dashboard, queue, case details, map intelligence, analytics, filters, search, themes, proof-before-close behavior, CSV import/export, and NYC sync.
- Do not change or delete existing `cases`, `work_items`, `proof`, or `history` data. New foreign keys to legacy `cases.key` must be nullable where imported records cannot be linked safely.
- Keep existing public/read-only behavior during transition only where it is explicitly intended. Government mutations must become authenticated and authorized before launch.
- Add citizen and government route modules and CSS modules alongside `board.js`; do not turn the existing SPA into a different framework merely to add V2.

## Reusable components

| Existing component | V2 use |
| --- | --- |
| `POST /api/complaints` | Replace its CSV-first persistence with a secure, authenticated citizen submission service while retaining a compatibility path only if required. |
| `normalize.js`, `triage.js` | Normalize and prioritize new complaints without changing historical ranking behavior. |
| `server/db.js` transactions | Extend for migrations and lifecycle writes. |
| `work_items`, `proof`, `history` | Preserve and adapt for government assignment, resolution evidence, and legacy case history. |
| `map/*`, MapLibre configuration | Reuse in the government portal; only expose appropriate citizen location views. |
| `createWriteLimiter`, CSP, error handler | Retain and strengthen. |
| Existing Node test suite | Retain as regression coverage and extend with auth/lifecycle tests. |

## Risks and decisions required before Phase 2

1. The production email provider and private evidence storage provider are not selected. Email verification/reset and private uploads cannot be completed securely until those are configured.
2. Current schema creation is embedded in application startup. V2 needs ordered migration files and a migration runner; automatic DDL is not sufficient for production evolution.
3. Current CSV fallback permits an unauthenticated complaint write to a repository file. V2 must make Postgres mandatory for authenticated citizen submissions; offline CSV remains a read/demo import source, not the system of record.
4. Existing officer names and ownership fields are free text. They cannot establish authorization and must be mapped to provisioned officer profiles.
5. Existing API read endpoints expose all cases. They must be split into public-safe, citizen-owned, and government-authorized views before the government portal is protected.
6. The existing 3 MB JSON parser limit conflicts with the requested 5 MB evidence allowance and base64 overhead. V2 should use streaming multipart upload with a 5 MB binary limit, not enlarge JSON blindly.

## Deployment impact

`render.yaml` declares one free Node web service with only `DATABASE_URL`. V2 will require secret configuration for session signing, email delivery, and private object storage, plus a production HTTPS deployment. Render's reverse proxy must be configured so secure cookies and client IP handling are correct (`trust proxy` only for the known proxy configuration).
