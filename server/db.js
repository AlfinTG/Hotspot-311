// Postgres access. DATABASE_URL is the only place the connection string lives.
import pg from "pg";

const {Pool} = pg;
let sharedPool = null;
let schemaPromise = null;

const SCHEMA = `
create table if not exists cases (
  key text primary key,
  opened timestamptz,
  closed timestamptz,
  agency text,
  problem text,
  borough text,
  status text,
  source text
);
create table if not exists work_items (
  id bigserial primary key,
  case_key text not null references cases(key) on delete cascade,
  owner text,
  state text not null default 'open',
  due date,
  opened_by text,
  closed_at timestamptz
);
create table if not exists proof (
  id bigserial primary key,
  work_item_id bigint not null references work_items(id) on delete cascade,
  note text not null,
  "by" text,
  at timestamptz not null default now()
);
create table if not exists history (
  id bigserial primary key,
  case_key text,
  work_item_id bigint,
  action text not null,
  old_state text,
  new_state text,
  note text,
  "by" text,
  at timestamptz not null default now()
);
create index if not exists cases_borough_idx on cases (borough);
create index if not exists cases_problem_idx on cases (problem);
create index if not exists cases_opened_idx on cases (opened);
create index if not exists work_items_case_idx on work_items (case_key);
create index if not exists proof_work_idx on proof (work_item_id);
create index if not exists history_case_idx on history (case_key);
`;

// V2 identity tables are additive. Legacy case records remain untouched.
const AUTH_SCHEMA = `
create table if not exists users (
  id uuid primary key,
  email text not null unique,
  password_hash text not null,
  role text not null check (role in ('CITIZEN', 'OFFICER', 'ADMIN')),
  email_verified_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists sessions (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  csrf_token_hash text not null,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  ip_hash text,
  user_agent_hash text,
  created_at timestamptz not null default now()
);
create table if not exists email_verification_tokens (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists password_reset_tokens (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists departments (
  id uuid primary key,
  code text not null unique,
  name text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists jurisdictions (
  id uuid primary key,
  name text not null,
  kind text not null,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (name, kind)
);
create table if not exists officer_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  department_id uuid not null references departments(id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists officer_jurisdictions (
  officer_id uuid not null references officer_profiles(user_id) on delete cascade,
  jurisdiction_id uuid not null references jurisdictions(id),
  primary key (officer_id, jurisdiction_id)
);
create table if not exists audit_logs (
  id uuid primary key,
  actor_id uuid references users(id) on delete set null,
  action text not null,
  target_type text not null,
  target_id text,
  outcome text not null check (outcome in ('success', 'denied', 'failure')),
  request_id uuid,
  ip_hash text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists sessions_user_active_idx on sessions (user_id, expires_at) where revoked_at is null;
create index if not exists verification_tokens_user_idx on email_verification_tokens (user_id, expires_at);
create index if not exists reset_tokens_user_idx on password_reset_tokens (user_id, expires_at);
create index if not exists officer_profiles_department_idx on officer_profiles (department_id) where active = true;
create index if not exists audit_logs_actor_created_idx on audit_logs (actor_id, created_at desc);
create index if not exists audit_logs_target_created_idx on audit_logs (target_type, target_id, created_at desc);
`;

// Kept separately so installations that already applied 002 receive audit logs.
const AUDIT_SCHEMA = `
create table if not exists audit_logs (
  id uuid primary key,
  actor_id uuid references users(id) on delete set null,
  action text not null,
  target_type text not null,
  target_id text,
  outcome text not null check (outcome in ('success', 'denied', 'failure')),
  request_id uuid,
  ip_hash text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_actor_created_idx on audit_logs (actor_id, created_at desc);
create index if not exists audit_logs_target_created_idx on audit_logs (target_type, target_id, created_at desc);
`;

// V2 citizen complaints are separate from imported legacy `cases` rows.
const CITIZEN_COMPLAINT_SCHEMA = `
create table if not exists complaints (
  id uuid primary key,
  reference text not null unique,
  citizen_id uuid not null references users(id),
  category text not null,
  description text not null,
  area text,
  latitude double precision,
  longitude double precision,
  status text not null check (status in ('SUBMITTED', 'UNDER_REVIEW', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CLOSED')),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists complaint_status_history (
  id uuid primary key,
  complaint_id uuid not null references complaints(id) on delete cascade,
  old_status text,
  new_status text not null,
  public_message text,
  internal_note text,
  actor_id uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create table if not exists complaint_evidence (
  id uuid primary key,
  complaint_id uuid not null references complaints(id) on delete cascade,
  uploader_id uuid not null references users(id),
  mime_type text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  bytes bytea not null,
  byte_size integer not null check (byte_size > 0 and byte_size <= 5242880),
  sha256 text not null,
  visibility text not null default 'private' check (visibility in ('private', 'citizen_visible')),
  created_at timestamptz not null default now()
);
create table if not exists notifications (
  id uuid primary key,
  user_id uuid not null references users(id) on delete cascade,
  complaint_id uuid references complaints(id) on delete cascade,
  kind text not null,
  body text not null,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists idempotency_keys (
  user_id uuid not null references users(id) on delete cascade,
  endpoint text not null,
  key text not null,
  request_hash text not null,
  response jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (user_id, endpoint, key)
);
create index if not exists complaints_citizen_created_idx on complaints (citizen_id, created_at desc);
create index if not exists complaints_status_created_idx on complaints (status, created_at desc);
create index if not exists complaint_history_complaint_idx on complaint_status_history (complaint_id, created_at);
create index if not exists complaint_evidence_complaint_idx on complaint_evidence (complaint_id);
create index if not exists notifications_user_created_idx on notifications (user_id, created_at desc);
`;

// Government workflow fields are additive to citizen complaint records.
const GOVERNMENT_WORKFLOW_SCHEMA = `
alter table complaints add column if not exists department_id uuid references departments(id);
alter table complaints add column if not exists jurisdiction_id uuid references jurisdictions(id);
alter table complaint_evidence add column if not exists kind text not null default 'report' check (kind in ('report', 'resolution'));
create table if not exists complaint_assignments (
  id uuid primary key,
  complaint_id uuid not null references complaints(id) on delete cascade,
  officer_id uuid not null references users(id),
  department_id uuid not null references departments(id),
  jurisdiction_id uuid not null references jurisdictions(id),
  assigned_by uuid references users(id),
  active boolean not null default true,
  assigned_at timestamptz not null default now(),
  unassigned_at timestamptz
);
create unique index if not exists complaint_active_assignment_idx on complaint_assignments (complaint_id) where active = true;
create index if not exists complaints_scope_idx on complaints (department_id, jurisdiction_id, status, created_at desc);
create index if not exists assignments_officer_active_idx on complaint_assignments (officer_id, active, assigned_at desc);
`;

const COMPLAINT_TRIAGE_SCHEMA = `
alter table complaints add column if not exists priority text not null default 'Low' check (priority in ('Low', 'Medium', 'High'));
alter table complaints add column if not exists triage_reason text;
alter table complaints add column if not exists due_at timestamptz;
create index if not exists complaints_priority_created_idx on complaints (priority, created_at desc);
`;

const DEMO_WORKSPACE_SCHEMA = `
create table if not exists workspaces (
  id uuid primary key,
  slug text not null unique,
  name text not null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
alter table users add column if not exists workspace_id uuid references workspaces(id);
alter table complaints add column if not exists workspace_id uuid references workspaces(id);
create index if not exists users_workspace_idx on users (workspace_id) where workspace_id is not null;
create index if not exists complaints_workspace_created_idx on complaints (workspace_id, created_at desc) where workspace_id is not null;
`;

// Operations Intelligence is additive: existing reports and their historical
// deadlines remain intact while new records receive explainable scores and SLA.
const OPERATIONS_INTELLIGENCE_SCHEMA = `
alter table complaints drop constraint if exists complaints_status_check;
alter table complaints add constraint complaints_status_check check (status in ('SUBMITTED', 'UNDER_REVIEW', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'RESOLVED_AWAITING_CONFIRMATION', 'DISPUTED', 'REOPENED', 'CLOSED'));
alter table complaints drop constraint if exists complaints_priority_check;
alter table complaints add constraint complaints_priority_check check (priority in ('Low', 'Medium', 'Moderate', 'High', 'Critical'));
alter table complaints add column if not exists priority_score integer check (priority_score between 0 and 100);
alter table complaints add column if not exists priority_factors jsonb;
alter table complaints add column if not exists priority_override text check (priority_override in ('Low', 'Moderate', 'High', 'Critical'));
alter table complaints add column if not exists priority_override_reason text;
alter table complaints add column if not exists priority_overridden_by uuid references users(id);
alter table complaints add column if not exists priority_overridden_at timestamptz;
alter table complaints add column if not exists sla_due_at timestamptz;
alter table complaints add column if not exists sla_warning_at timestamptz;
alter table complaints add column if not exists sla_changed_at timestamptz;
alter table complaints add column if not exists sla_change_reason text;
alter table complaints add column if not exists sla_changed_by uuid references users(id);
alter table complaints add column if not exists resolution_note text;
alter table complaints add column if not exists resolved_at timestamptz;
alter table complaints add column if not exists closed_at timestamptz;
alter table complaints add column if not exists citizen_response text check (citizen_response in ('CONFIRMED', 'DISPUTED'));
alter table complaints add column if not exists citizen_response_note text;
alter table complaints add column if not exists citizen_responded_at timestamptz;
create index if not exists complaints_sla_idx on complaints (sla_due_at, status) where sla_due_at is not null;
create table if not exists complaint_escalations (
  id uuid primary key, complaint_id uuid not null references complaints(id) on delete cascade,
  rule_key text not null, severity text not null, body text not null,
  created_at timestamptz not null default now(), acknowledged_at timestamptz,
  unique (complaint_id, rule_key)
);
create index if not exists complaint_escalations_created_idx on complaint_escalations (created_at desc);
`;

// Resolution work is submitted by the assigned officer, then verified by an
// administrator before it is presented to the citizen for confirmation.
const RESOLUTION_VERIFICATION_SCHEMA = `
alter table complaints drop constraint if exists complaints_status_check;
alter table complaints add constraint complaints_status_check check (status in ('SUBMITTED', 'UNDER_REVIEW', 'ASSIGNED', 'IN_PROGRESS', 'RESOLUTION_SUBMITTED', 'RESOLVED', 'RESOLVED_AWAITING_CONFIRMATION', 'DISPUTED', 'REOPENED', 'CLOSED'));
alter table complaints add column if not exists resolution_verified_by uuid references users(id);
alter table complaints add column if not exists resolution_verified_at timestamptz;
create index if not exists complaints_resolution_review_idx on complaints (status, updated_at desc) where status = 'RESOLUTION_SUBMITTED';
`;

const WORKFORCE_CONTRACTORS_SCHEMA = `
alter table complaint_assignments add column if not exists assignee_type text not null default 'officer' check (assignee_type in ('officer', 'contractor'));
alter table complaint_assignments add column if not exists contractor_name text;
alter table complaint_assignments add column if not exists due_at timestamptz;
alter table complaints add column if not exists progress_percent integer not null default 0 check (progress_percent between 0 and 100);
alter table complaints add column if not exists last_progress_note text;
`;

const MIGRATIONS = [
  {id: "001_legacy_schema", sql: SCHEMA},
  {id: "002_v2_auth", sql: AUTH_SCHEMA},
  {id: "003_v2_audit_logs", sql: AUDIT_SCHEMA},
  {id: "004_v2_citizen_complaints", sql: CITIZEN_COMPLAINT_SCHEMA},
  {id: "005_v2_government_workflow", sql: GOVERNMENT_WORKFLOW_SCHEMA},
  {id: "006_v2_complaint_triage", sql: COMPLAINT_TRIAGE_SCHEMA},
  {id: "007_v2_demo_workspaces", sql: DEMO_WORKSPACE_SCHEMA},
  {id: "008_v2_operations_intelligence", sql: OPERATIONS_INTELLIGENCE_SCHEMA},
  {id: "009_v2_resolution_verification", sql: RESOLUTION_VERIFICATION_SCHEMA},
  {id: "010_v2_workforce_contractors", sql: WORKFORCE_CONTRACTORS_SCHEMA},
];

export class NoDatabaseError extends Error {
  constructor() {
    super("The database is not connected.");
    this.status = 503;
  }
}

export function databaseConfigured() {
  return Boolean(process.env.DATABASE_URL);
}

export function getPool() {
  if (!databaseConfigured()) return null;
  if (!sharedPool) {
    const connectionString = process.env.DATABASE_URL;
    const local = /(^|@)(localhost|127\.0\.0\.1)[:/]/.test(connectionString);
    sharedPool = new Pool({
      connectionString,
      max: 5,
      connectionTimeoutMillis: 8000,
      idleTimeoutMillis: 20000,
      ssl: local ? undefined : {rejectUnauthorized: false},
    });
    sharedPool.on("error", error => {
      console.error("Postgres pool error:", error.message);
    });
  }
  return sharedPool;
}

export async function ensureSchema() {
  const pool = getPool();
  if (!pool) throw new NoDatabaseError();
  if (!schemaPromise) {
    schemaPromise = (async () => {
      await pool.query("create table if not exists schema_migrations (id text primary key, applied_at timestamptz not null default now())");
      for (const migration of MIGRATIONS) {
        const applied = await pool.query("select 1 from schema_migrations where id = $1", [migration.id]);
        if (applied.rowCount) continue;
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(migration.sql);
          await client.query("insert into schema_migrations (id) values ($1)", [migration.id]);
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK").catch(() => {});
          throw error;
        } finally {
          client.release();
        }
      }
    })().catch(error => {
      schemaPromise = null;
      throw error;
    });
  }
  return schemaPromise;
}

export async function query(text, params = []) {
  const pool = getPool();
  if (!pool) throw new NoDatabaseError();
  await ensureSchema();
  return pool.query(text, params);
}

export async function withClient(work) {
  const pool = getPool();
  if (!pool) throw new NoDatabaseError();
  await ensureSchema();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function closePool() {
  if (!sharedPool) return;
  const pool = sharedPool;
  sharedPool = null;
  schemaPromise = null;
  await pool.end();
}
