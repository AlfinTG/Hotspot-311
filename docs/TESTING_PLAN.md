# V2 testing plan

## Baseline regression

Run the existing `npm test` suite before and after each implementation stage. It currently covers CSV behavior, routes, dashboard/API responses, map logic, triage, photo-analysis paths, security headers, deployment configuration, and database behavior where embedded PostgreSQL is available. Preserve its no-database fallback tests; V2 tests must distinguish that legacy read-only fallback from authenticated citizen persistence, which requires a database.

## New automated tests

| Area | Required cases |
| --- | --- |
| Authentication | citizen registration, duplicate email, verification, valid/invalid citizen and officer login, no officer public registration, reset non-enumeration, token expiry/single use, logout, session expiry/rotation/revocation. |
| Authorization | unauthenticated denial, citizen-to-citizen isolation, citizen denial of government/admin routes, officer department/jurisdiction denial, deactivated officer denial, administrator provisioning restrictions, frontend role spoofing ignored. |
| CSRF/session | missing/invalid CSRF rejected, HttpOnly/SameSite/Secure production attributes, expired/revoked session rejected. |
| Complaints | server validation, idempotent retry returns same reference, duplicate race, transactional rollback, legitimate citizen submission appears in authorized government queue, status transition matrix, optimistic-concurrency conflict. |
| Evidence | >5 MB rejected, extension/MIME mismatch rejected, invalid magic bytes rejected, private object cannot be retrieved anonymously or by another citizen, authorized resolution evidence works, closure without evidence rejected. |
| Notifications/audit | status update creates caller-only notification and public timeline event; internal note remains private; audit actor/action/outcome are recorded without secrets. |
| Data integrations | seed and NYC sync preserve V2 records and do not leak protected fields through exports/map/public endpoints. |
| Demo | citizen demo submission is visible only in the paired demo government workspace; separate demo workspace is isolated; no client-side privileged secret/bypass exists. |
| Security | CSP still permits MapLibre resources, error body has no stack trace, parameterization/allowlisted sort behavior, rate limits, dependency scan policy. |

## Test environments and gates

- Unit-test pure lifecycle/authorization/validation functions.
- Integration-test Express routes against disposable PostgreSQL with migrations applied.
- Add multipart upload tests with an isolated fake private storage adapter.
- Use browser-level smoke tests for landing portal choice, citizen report flow, government case transition, theme/responsive behavior, MapLibre fallback, and accessibility keyboard paths.
- CI gates: lint/format if adopted, migration-on-empty and migration-on-legacy fixtures, full test suite, dependency audit review, and no tracked secret scan.

Manual release checks cover HTTPS cookies behind the deployment proxy, real email delivery/link handling, private object authorization, staff provisioning, data retention, audit review, and migration backup/restore rehearsal. A feature is not marked complete merely because its screen renders.
