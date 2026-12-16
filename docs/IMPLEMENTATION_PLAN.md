# V2 implementation plan

## Guardrails

Work from a clean, committed baseline on a dedicated feature branch. This repository currently has substantial uncommitted work, so no branch switch, migration, or broad refactor should occur until the owner chooses how to preserve/commit it. All V2 changes are additive and independently tested; no existing complaint data is deleted or overwritten.

## Phase sequence

1. **Repository analysis (complete):** this document set records verified architecture, gaps, migration needs, API boundaries, and test scope.
2. **Foundation:** add dependency choices only after review; introduce migration runner, configuration validation, request IDs, structured safe logs, and test helpers. Establish development/CI database instructions.
3. **Identity:** implement password hashing (Argon2id or bcrypt), accounts, opaque sessions, CSRF, verification/reset token flows, login/logout, and account provisioning. Do not expose an officer registration endpoint.
4. **Authorization:** build deny-by-default role, ownership, department, and jurisdiction middleware. Protect existing government mutation endpoints before exposing government sign-in.
5. **Complaint domain:** add V2 tables, compatibility adapter, lifecycle validator, transactional idempotent submission, audit records, notifications, and optimistic concurrency.
6. **Evidence:** add private image upload/storage abstraction, magic-byte/MIME/size validation, authorized streaming retrieval, and required resolution evidence. Keep the existing photo-analysis feature separate from stored evidence until it passes the new controls.
7. **Citizen portal:** add isolated routes/views for dashboard, report, my complaints, notifications, and account; reuse the visual language but not the operations controls. Make progress polling deliberate and bounded.
8. **Government portal integration:** preserve dashboard/map/analytics; remove citizen report entry from government navigation; bind queue/case actions to authenticated V2 APIs and show new citizen cases.
9. **Demo:** create a separate demo workspace/tenant configuration and provision server-side demo identities. Never put credentials or bypass logic in client code.
10. **Hardening and release:** regression tests, security review, migration rehearsal on populated legacy data, performance/accessibility review, secret/deployment checklist, and rollback plan.

## Existing files expected to change or gain companions

| Area | Plan |
| --- | --- |
| `server/index.js` | Add secure cookie/proxy/config middleware without weakening CSP. |
| `server/api.js` | Preserve legacy routes initially; split V2 routers into dedicated auth, citizen, government, admin, and evidence modules. |
| `server/db.js` | Evolve to migration-led schema access; preserve its transaction helper. |
| `server/seed.js`, `server/sync.js` | Keep import/sync, ensure they cannot overwrite V2 citizen records or expose private fields. |
| `index.html`, `board.js`, `router.js`, CSS | Preserve desk; add portal-specific entry points and route modules. |
| `tests/` | Preserve all existing tests and add V2 integration/security coverage. |
| `docs/` | Maintain contracts, migration notes, threat model, and deployment runbook. |

## Definition of done for a later implementation phase

Each phase is complete only when its migrations are reversible/additive as applicable, automated tests pass, manual role-isolation checks pass, no secrets enter tracked files, and existing dashboard regression tests still pass. Unresolved infrastructure needs (email, storage, HTTPS/edge limits) are documented rather than simulated as production-ready.
