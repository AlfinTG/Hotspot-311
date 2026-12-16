# V2 database schema and migration plan

## Existing verified schema

The legacy schema contains `cases`, `work_items`, `proof`, and `history`; `cases.key` is its primary key. V2 is now additive: `server/db.js` records applied migrations in `schema_migrations` and creates the identity, complaint, audit, and workflow tables described below. The legacy tables are not modified or backfilled.

## New tables

All V2 tables use UUID primary keys (generated in application code or via a documented PostgreSQL extension), `timestamptz`, foreign keys, constraints, and indexes. Password hashes and session secrets are never returned by queries used for API responses.

| Table | Essential fields and constraints |
| --- | --- |
| `users` | `id`, unique normalized `email`, `password_hash`, `role` constrained to `CITIZEN`, `OFFICER`, `ADMIN`, `email_verified_at`, timestamps, account state. |
| `sessions` | opaque token digest (unique), `user_id`, issued/rotated/expires/revoked timestamps, optional IP/user-agent hashes. Only the raw token is in the HttpOnly cookie. |
| `password_reset_tokens` | token digest (unique), `user_id`, expiry, used timestamp. |
| `email_verification_tokens` | token digest (unique), `user_id`, expiry, consumed timestamp. |
| `departments` | unique code and name. |
| `jurisdictions` | name, type, parent hierarchy/geometry reference as approved; avoid storing unvalidated geometry in application SQL. |
| `officer_profiles` | `user_id` unique, `department_id`, active state; officer-only. |
| `officer_jurisdictions` | unique `(officer_id, jurisdiction_id)` authorization mapping. |
| `complaints` | V2 complaint id, unique public reference, `citizen_id`, category, description, area, optional coordinates, lifecycle status, optimistic version, priority/reason/due time, department/jurisdiction, timestamps. Citizen records are database-authoritative. |
| `complaint_assignments` | complaint, officer, department/jurisdiction snapshot, assigned/unassigned timestamps. Only one active assignment per complaint (partial unique index). |
| `complaint_evidence` | complaint, uploader, server-detected MIME type, private PostgreSQL bytes, byte size <= 5 MB, SHA-256, report/resolution kind, visibility, timestamps. Never store public object URLs. |
| `complaint_status_history` | complaint, old/new status, public update text, internal note, actor, timestamp. Internal notes are never included in citizen queries. |
| `notifications` | recipient, complaint, type, public payload, read timestamp, created timestamp. |
| `idempotency_keys` | citizen, endpoint, request hash, response status/body snapshot, expiry; unique `(user_id, endpoint, key)`. |
| `audit_logs` | actor nullable only for system events, action, target type/id, outcome, request/correlation id, minimal IP metadata, timestamp. No passwords, tokens, or raw evidence URLs. |

## Lifecycle and compatibility

The controlled complaint state enum/check constraint is `SUBMITTED`, `UNDER_REVIEW`, `ASSIGNED`, `IN_PROGRESS`, `RESOLVED`, `CLOSED`. A transition table in application code accepts only documented forward transitions, with an explicit authorized reopen policy if later approved. `RESOLVED`/`CLOSED` requires qualifying resolution evidence. `version` is incremented with `UPDATE ... WHERE id = $1 AND version = $2` to prevent conflicting updates.

Existing records remain in legacy tables. Migration does not recast their historical `status` values or manufacture owners/users. V2 citizen complaints are exposed through the dedicated government portal queue; the existing legacy map/dashboard remains a separate, preserved view. There is no fabricated legacy link or automatic backfill.

## Migration sequence

1. `001_legacy_schema` preserves the existing tables under the migration ledger.
2. `002_v2_auth` and `003_v2_audit_logs` add identity, scope, sessions, and audit tables.
3. `004_v2_citizen_complaints` through `006_v2_complaint_triage` add the citizen workflow, government assignment workflow, and priority data.
4. Seed only non-secret departments, jurisdictions, and administrator-provisioned demo accounts through a secure development-only seeder. Do not migrate or overwrite existing cases.

See [MIGRATIONS.md](MIGRATIONS.md) for the exact migration inventory.

Every migration must be tested against an empty database and a database containing existing `cases`, `work_items`, `proof`, and `history` rows. Rollback strategy: use additive migrations; do not drop legacy tables in V2.
