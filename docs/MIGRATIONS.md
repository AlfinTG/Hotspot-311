# V2 migration inventory

`server/db.js` applies additive migrations through a `schema_migrations` ledger. Each migration is idempotent and is run in its own transaction. None drops or rewrites legacy `cases`, `work_items`, `proof`, or `history` records.

| ID | Adds |
| --- | --- |
| `001_legacy_schema` | Existing dashboard tables and indexes. |
| `002_v2_auth` | Users, opaque sessions, verification/reset tokens, departments, jurisdictions, officer profiles, and scope grants. |
| `003_v2_audit_logs` | Persistent security audit events. |
| `004_v2_citizen_complaints` | Database-authoritative V2 complaints, timeline, private evidence bytes, notifications, and idempotency records. |
| `005_v2_government_workflow` | Department/jurisdiction fields, active assignment records, and resolution evidence classification. |
| `006_v2_complaint_triage` | Server-side priority, reason, and due date for new citizen complaints. |
| `007_v2_demo_workspaces` | Isolated workspace identifiers for demo users and complaints. |

## Data authority

CSV and NYC Open Data remain import/read sources for the legacy operations dashboard. New authenticated citizen complaints use `complaints` as their only authoritative record and are never appended to `data/requests.csv`. The current legacy export therefore contains only legacy/public-source fields; it does not expose V2 account, evidence, or notification data.

## Operational limitation

Evidence is stored as private PostgreSQL `bytea` in the present implementation. It is accessed only through ownership/scope-checked endpoints. A production deployment with high evidence volume should migrate the encrypted payload to private object storage while retaining `complaint_evidence` metadata and authorization checks.

## Demo provisioning

Run `npm run seed-demo` with `DEMO_CITIZEN_PASSWORD` and `DEMO_OFFICER_PASSWORD` set in the deployment secret store. It creates normal, separately scoped accounts in an `is_demo` workspace; it does not add an authentication bypass or put credentials in browser code.
