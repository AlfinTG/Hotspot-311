# V2 API contract

## Conventions

- JSON APIs live below `/api/v2`; existing `/api` endpoints remain during migration and are regression-tested.
- All state-changing requests require an authenticated session where applicable, a CSRF token/header, JSON or multipart validation, and server-side authorization.
- Error responses use `{ "error": "safe message", "code": "STABLE_CODE" }`; never return stack traces, hash values, raw tokens, or private storage locations.
- User identity, role, department, jurisdiction, and ownership are taken from the session and database, never request body fields.

## Authentication

| Method/path | Actor | Purpose |
| --- | --- | --- |
| `POST /api/v2/auth/citizens/register` | anonymous | Create unverified citizen and send verification email. |
| `POST /api/v2/auth/login` | citizen/officer/admin | Authenticate, rotate session, set HttpOnly cookie. Portal intent is validated against account role. |
| `POST /api/v2/auth/logout` | authenticated | Revoke current session and clear cookie. |
| `POST /api/v2/auth/email-verifications` | authenticated/unverified | Send or resend bounded verification email. |
| `POST /api/v2/auth/email-verifications/confirm` | anonymous with one-time token | Verify email. |
| `POST /api/v2/auth/password-resets` | anonymous | Request reset without account enumeration. |
| `POST /api/v2/auth/password-resets/confirm` | anonymous with one-time token | Set password and invalidate active sessions. |
| `GET /api/v2/auth/me` | authenticated | Return safe identity and portal capabilities. |

There is no officer registration endpoint. Administrators provision officers through a protected administrative API or controlled server-side process.

## Citizen APIs

| Method/path | Authorization | Purpose |
| --- | --- | --- |
| `GET /api/v2/citizen/dashboard` | `CITIZEN` | Caller-only totals and recent complaints. |
| `POST /api/v2/citizen/complaints` | `CITIZEN` + CSRF | JSON complaint submission; requires `Idempotency-Key`; validates optional JPEG/PNG/WebP evidence and returns the actual reference number. Email verification is not yet a submission prerequisite. |
| `GET /api/v2/citizen/complaints` | `CITIZEN` | Caller-owned list. |
| `GET /api/v2/citizen/complaints/:reference` | owner only | Public complaint details/timeline only. |
| `GET /api/v2/citizen/notifications` | `CITIZEN` | Caller notifications. |
| `PATCH /api/v2/citizen/notifications/:id/read` | notification recipient | Mark read. |
| `GET /api/v2/citizen/evidence/:id` | complaint owner | Authorized private evidence stream. |

## Government APIs

| Method/path | Authorization | Purpose |
| --- | --- | --- |
| `GET /api/v2/government/queue` | `OFFICER`/`ADMIN`, scoped | Queue limited to authorized department/jurisdictions. |
| `GET /api/v2/government/dashboard` | `OFFICER`/`ADMIN`, scoped | Safe aggregate counts for the authorized queue. |
| `GET /api/v2/government/assignment-options` | `OFFICER`/`ADMIN` | Server-derived allowed departments, jurisdictions, and assignable officers. |
| `GET /api/v2/government/complaints/:reference` | scoped officer or admin | Full case details including internal notes. |
| `POST /api/v2/government/complaints/:reference/assignments` | `ADMIN`, or scoped officer assigning self | Assign/reassign with audited transaction. |
| `POST /api/v2/government/complaints/:reference/status` | scoped officer/admin | Validated transition using optimistic version; emits status history/notification. |
| `POST /api/v2/government/complaints/:reference/evidence` | scoped officer/admin | Verified private image upload/resolution evidence. |
| `GET /api/v2/government/evidence/:id` | scoped officer/admin | Authorized private evidence stream. |
| `POST /api/v2/admin/departments` | `ADMIN` + CSRF | Create department. |
| `POST /api/v2/admin/jurisdictions` | `ADMIN` + CSRF | Create jurisdiction. |
| `POST /api/v2/admin/officers` | `ADMIN` + CSRF | Provision scoped officer; no public equivalent. |

Existing summary, map, CSV import/export, seed, and sync APIs require an endpoint-by-endpoint authorization review. Government-only mutations (`seed`, sync trigger, work-item operations, proof, case notes) must not remain anonymously callable once the government portal is secured. Public aggregate views must exclude PII and precise citizen location where policy requires.

## Transactional guarantees

Submission transaction: idempotency reservation, complaint creation, initial status history, optional private evidence, triage, and the saved response. Status-change transaction: scope check, optimistic version update, status history, evidence requirement check, citizen notification, and audit record. Repeated idempotent requests return the original response, not duplicate complaints.
