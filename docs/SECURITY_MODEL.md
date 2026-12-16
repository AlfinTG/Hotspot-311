# V2 security model

## Current verified controls and gaps

The current server has a CSP compatible with MapLibre/NYC data, `nosniff`, anti-framing, restricted permissions policy, 3 MB JSON bodies, a memory-based write limiter, parameterized PostgreSQL values, and a safe outward 5xx response. Existing code has no authentication, sessions, CSRF protection, role checks, ownership checks, department/jurisdiction enforcement, persistent audit logging, email flows, or private evidence storage. Existing write endpoints accept actor/owner text from clients and must not be trusted for V2 identity.

## Trust boundaries

- Browser input is untrusted, including route parameters, filenames, MIME claims, URLs, and role-like fields.
- The session cookie identifies a user only after server-side lookup and expiry/revocation checks.
- PostgreSQL and private object storage are trusted services, but all access is mediated by the app.
- NYC Open Data and map CDNs are external dependencies permitted only by an intentionally narrow CSP.

## Required controls

| Threat | V2 control |
| --- | --- |
| SQL injection | Parameterized queries only; fixed SQL fragments/allowlists for sort/filter values; validation. |
| XSS | Render user values with DOM `textContent`; avoid unsafe HTML; validate Content Security Policy continuously. |
| CSRF | Per-session CSRF token validated on every cookie-authenticated state change; cookie `SameSite=Lax` (or stricter where compatible). |
| Session theft/fixation | Opaque random tokens stored hashed, HttpOnly cookie, `Secure` in production, expiry, rotation after login, revocation on logout/reset. |
| Brute force/abuse | Per-IP and per-account login/reset/register limits, bounded body/upload size, production edge protection. |
| IDOR/privilege escalation | Server-side ownership/scope queries; deny by default; no role/actor identifiers accepted from frontend. |
| Malicious upload | Multipart streaming, 5 MB binary limit, magic-byte verification for approved JPEG/PNG/WebP, generated object keys, private storage, malware scanning if infrastructure supports it. |
| Duplicate submission | Required idempotency key plus database uniqueness and request hash. |
| Race conditions | Database transactions, row/version locking, active-assignment uniqueness. |
| Sensitive logging | Structured audit logs without passwords, cookies, raw reset tokens, evidence URLs, descriptions where unnecessary, or stack traces to clients. |

## Authorization policy

- `CITIZEN`: only own profile, complaints, permitted evidence, and notifications.
- `OFFICER`: only currently active complaints within assigned department and jurisdiction; permissions are queried server-side.
- `ADMIN`: manages officer access and authorized cross-scope operations; no implicit public access.
- Anonymous users: landing/auth endpoints only. Public aggregate information, if retained, must be explicitly safe and cannot include private complaint details.

Middleware order: request ID and safe logging → baseline rate limits → session loading → CSRF for mutations → route validation → role middleware → ownership/department/jurisdiction middleware → handler → audit logging. Missing or conflicting authorization data denies access.

## Operational requirements

Secrets are injected through the host, never committed or rendered. Production uses HTTPS and `Secure` cookies. Dependency checks run in CI (`npm audit` with a reviewed policy plus lockfile updates). CSP changes must be tested with MapLibre, unpkg, OpenStreetMap/Carto tiles, and NYC Open Data. These controls reduce risk; they do not make the platform cyberattack-proof.
