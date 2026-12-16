# Unified Government Portal — migration plan

## Baseline decision

The legacy dashboard is the UI foundation: it already provides the navigation,
filters, MapLibre map, analytics, reports, responsive layout, and theme system.
The V2 API is the operational authority: it provides authenticated citizen
complaints, workspace isolation, department/jurisdiction authorization, audit
logging, priority, SLA, assignments, evidence, and resolution workflow.

## Data contexts

1. **Citizen Operations** — authenticated `/api/v2/government` records from
   `complaints`; writable only through the secure V2 routes.
2. **NYC Open Data — Analytics** — legacy `cases`/CSV/live-feed records;
   read-only and never mixed with operational totals or actions.
3. **Demo workspace** — V2 operational records filtered by the authenticated
   demo workspace; it is isolated by the existing server-side workspace scope.

## Incremental implementation

1. Add a normalized, source-labelled government data-access layer. It will
   expose only authorized operational records and read-only normalized NYC rows.
2. Add a signed-in unified government shell that reuses the legacy dashboard
   visual language and supplies a server-validated context selector.
3. Route Overview, Cases, Queue, Map, Workload, Reports, Briefing, and
   Notifications through the selected context. Cancel stale requests when the
   context changes and disable unsupported actions for analytics data.
4. Reuse existing V2 operational actions rather than copying assignment,
   priority, SLA, evidence, or resolution business rules into the frontend.
5. Preserve the old dashboard until the unified version passes workflow,
   access-control, map, and regression checks. Retire duplicated navigation
   only after that verification.

## Safety constraints

- External data is never written to `complaints`; operational data is never
  written to the CSV or legacy `cases` store.
- Workspace, department, and jurisdiction checks remain server-side.
- External records have no mutation endpoints.
- No geographic coordinates, officer locations, or assignments are invented.
- Existing dirty worktree changes are preserved; no reset or destructive
  migration is part of this plan.
