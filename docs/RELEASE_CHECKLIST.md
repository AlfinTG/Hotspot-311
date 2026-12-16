# V2 release checklist

## Verified locally

- `npm audit --omit=dev --json`: 0 vulnerabilities.
- Authentication, citizen complaint isolation, security, dashboard, map, CSV, and legacy API tests run locally.
- V2 migrations are additive and use `schema_migrations`; legacy complaint records are not overwritten.
- Evidence is signature-checked, bounded to 5 MB decoded, authorization-gated, and not exported through CSV.

## Known test result

The complete suite currently reports 122/123 passing. The one failure is pre-existing in `tests/db.test.js`: `C3 the five cards and age bands match the page` compares legacy dashboard counts and reports `1832 !== 1834`. It is unrelated to V2 routes, migrations, or authentication and should be resolved before treating the legacy dashboard regression suite as fully green.

## Deployment prerequisites

1. Configure `DATABASE_URL`, `NODE_ENV=production`, and HTTPS on the hosting platform.
2. Run `npm run bootstrap-admin` once with the two `BOOTSTRAP_ADMIN_*` secrets set.
3. Configure `EMAIL_DELIVERY_URL` and, if required, `EMAIL_DELIVERY_TOKEN` before enabling real verification/reset delivery.
4. Create departments and jurisdictions, then provision officers through the administrator API.
5. For the hackathon demo, set `DEMO_CITIZEN_PASSWORD` and `DEMO_OFFICER_PASSWORD`, then run `npm run seed-demo`.
6. Store secrets only in the deployment secret manager. Do not commit or embed them in browser code.

## Remaining operational limits

- Rate limits are process-local; production should add shared edge or Redis-backed limits.
- Evidence bytes are currently private PostgreSQL data; migrate payloads to encrypted private object storage before high-volume production use.
- The existing legacy desk endpoints remain as a compatibility surface and need a separate authorization migration before public production exposure.
- These measures reduce risk but do not make the platform cyberattack-proof.
