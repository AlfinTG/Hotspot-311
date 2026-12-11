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
    schemaPromise = pool.query(SCHEMA).catch(error => {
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
