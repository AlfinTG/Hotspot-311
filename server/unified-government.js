import express from "express";
import {query} from "./db.js";
import {requireRole} from "./auth.js";
import {slaState} from "./operations.js";

export const unifiedGovernmentRouter = express.Router();
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const text = value => (typeof value === "string" ? value.trim() : "");
const integer = (value, fallback, max) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
};

export const DATASETS = Object.freeze({
  citizen_operations: {id: "citizen_operations", label: "Citizen Operations", mode: "operational", readOnly: false},
  nyc_open_data: {id: "nyc_open_data", label: "NYC Open Data — Analytics", mode: "analytics", readOnly: true},
});

/** A deliberately small common shape: private fields are never normalized for analytics. */
export function normalizeOperationalRecord(row) {
  const createdMs = row.created_at ? new Date(row.created_at).getTime() : NaN;
  const daysSinceSubmission = Number.isFinite(createdMs) ? Math.max(0, Math.floor((Date.now() - createdMs) / 86400000)) : 0;
  return {
    id: row.id,
    source: "citizen_operations",
    externalId: null,
    workspaceId: row.workspace_id,
    jurisdictionId: row.jurisdiction_id,
    departmentId: row.department_id || null,
    reference: row.reference,
    category: row.category,
    description: row.description,
    area: row.area,
    latitude: row.latitude,
    longitude: row.longitude,
    sourceStatus: null,
    operationalStatus: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    resolvedAt: row.resolved_at || null,
    closedAt: row.closed_at || null,
    resolutionNote: row.resolution_note || null,
    daysSinceSubmission,
    progressPercent: Number.isFinite(Number(row.progress_percent)) ? Number(row.progress_percent) : 0,
    lastProgressNote: row.last_progress_note || null,
    priority: row.priority,
    priorityScore: row.priority_score,
    slaDueAt: row.sla_due_at,
    sla: slaState(row.sla_due_at, row.sla_warning_at),
    department: row.department || null,
    officer: row.officer_email || null,
    officerId: row.officer_id || null,
    assigneeType: row.assignee_type || null,
    contractorName: row.contractor_name || null,
    assignmentDueAt: row.assignment_due_at || null,
    canManage: true,
  };
}

export function normalizeNycRecord(row) {
  return {
    id: `nyc:${row.key}`,
    source: "nyc_open_data",
    externalId: row.key,
    workspaceId: null,
    jurisdictionId: null,
    reference: row.key,
    category: row.problem,
    description: null,
    area: row.borough,
    latitude: null,
    longitude: null,
    sourceStatus: row.status,
    operationalStatus: null,
    createdAt: row.opened,
    updatedAt: row.closed || row.opened,
    priority: null,
    priorityScore: null,
    slaDueAt: null,
    sla: {state: "UNSET", remainingMs: null},
    department: row.agency || null,
    officer: null,
    canManage: false,
  };
}

function operationsScope(user) {
  const params = [user.workspace_id || null];
  let where = "where c.workspace_id is not distinct from $1";
  if (user.role === "OFFICER") {
    params.push(user.id);
    where += " and exists (select 1 from officer_profiles p join officer_jurisdictions oj on oj.officer_id = p.user_id where p.user_id = $2 and p.active and p.department_id = c.department_id and oj.jurisdiction_id = c.jurisdiction_id)";
  }
  return {where, params};
}

async function operationRecords(user, input) {
  const {where, params} = operationsScope(user);
  const category = text(input.category); const area = text(input.area); const status = text(input.status); const priority = text(input.priority); const search = text(input.q);
  const limit = integer(input.limit, 100, 200); const offset = Math.max(0, Number(input.offset) || 0);
  if (category) { params.push(category); where += ` and c.category = $${params.length}`; }
  if (area) { params.push(area); where += ` and c.area = $${params.length}`; }
  if (status) { params.push(status); where += ` and c.status = $${params.length}`; }
  if (["Low", "Moderate", "High", "Critical"].includes(priority)) { params.push(priority); where += ` and c.priority = $${params.length}`; }
  if (search) { params.push(`%${search}%`); where += ` and (c.reference ilike $${params.length} or c.category ilike $${params.length} or c.area ilike $${params.length} or c.description ilike $${params.length})`; }
  params.push(limit, offset);
  const sort = text(input.sort);
  const ordering = sort === "age" ? "c.created_at asc" : sort === "priority" ? "case c.priority when 'Critical' then 1 when 'High' then 2 when 'Moderate' then 3 else 4 end, c.created_at asc" : "c.sla_due_at asc nulls last, c.created_at desc";
  const records = await query(
    "select c.id, c.workspace_id, c.department_id, c.jurisdiction_id, c.reference, c.category, c.description, c.area, c.latitude, c.longitude, c.status, c.created_at, c.updated_at, c.resolved_at, c.closed_at, c.resolution_note, c.progress_percent, c.last_progress_note, c.priority, c.priority_score, c.sla_due_at, c.sla_warning_at, d.name as department, a.officer_id, a.assignee_type, a.contractor_name, a.due_at as assignment_due_at, u.email as officer_email from complaints c left join departments d on d.id=c.department_id left join complaint_assignments a on a.complaint_id=c.id and a.active left join users u on u.id=a.officer_id " + where + " order by " + ordering + " limit $" + (params.length - 1) + " offset $" + params.length,
    params,
  );
  return records.rows.map(normalizeOperationalRecord);
}

async function nycRecords(input) {
  const params = []; const clauses = [];
  const category = text(input.category); const area = text(input.area); const status = text(input.status); const search = text(input.q);
  const limit = integer(input.limit, 100, 200); const offset = Math.max(0, Number(input.offset) || 0);
  if (category) { params.push(category); clauses.push(`problem = $${params.length}`); }
  if (area) { params.push(area); clauses.push(`borough = $${params.length}`); }
  if (status) { params.push(status); clauses.push(`status = $${params.length}`); }
  if (search) { params.push(`%${search}%`); clauses.push(`(key ilike $${params.length} or problem ilike $${params.length} or borough ilike $${params.length} or agency ilike $${params.length})`); }
  params.push(limit, offset);
  const where = clauses.length ? `where ${clauses.join(" and ")}` : "";
  const records = await query("select key, opened, closed, agency, problem, borough, status from cases " + where + " order by opened desc nulls last, key limit $" + (params.length - 1) + " offset $" + params.length, params);
  return records.rows.map(normalizeNycRecord);
}

unifiedGovernmentRouter.use((req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
unifiedGovernmentRouter.use(requireRole("OFFICER", "ADMIN"));

unifiedGovernmentRouter.get("/contexts", wrap(async (req, res) => {
  const contexts = [DATASETS.citizen_operations, DATASETS.nyc_open_data];
  res.json({contexts, defaultContext: "citizen_operations", user: {role: req.auth.user.role, workspaceId: req.auth.user.workspace_id || null}});
}));

unifiedGovernmentRouter.get("/records", wrap(async (req, res) => {
  const source = text(req.query.source) || "citizen_operations";
  if (!DATASETS[source]) return res.status(400).json({error: "Choose a supported data source.", code: "INVALID_SOURCE"});
  const records = source === "citizen_operations" ? await operationRecords(req.auth.user, req.query) : await nycRecords(req.query);
  res.json({source, readOnly: DATASETS[source].readOnly, records});
}));

unifiedGovernmentRouter.get("/records/:source/:reference", wrap(async (req, res) => {
  const source = text(req.params.source); const reference = text(req.params.reference);
  if (!DATASETS[source] || !reference) return res.status(400).json({error: "Choose a supported record.", code: "INVALID_RECORD"});
  if (source === "nyc_open_data") {
    const found = await query("select key, opened, closed, agency, problem, borough, status from cases where key = $1", [reference]);
    if (!found.rowCount) return res.status(404).json({error: "Record not found.", code: "NOT_FOUND"});
    return res.json({source, readOnly: true, record: normalizeNycRecord(found.rows[0]), history: [], evidence: []});
  }
  const {where, params} = operationsScope(req.auth.user);
  params.push(reference);
  const found = await query("select c.id, c.workspace_id, c.department_id, c.jurisdiction_id, c.reference, c.category, c.description, c.area, c.latitude, c.longitude, c.status, c.version, c.created_at, c.updated_at, c.resolved_at, c.closed_at, c.resolution_note, c.progress_percent, c.last_progress_note, c.priority, c.priority_score, c.sla_due_at, c.sla_warning_at, d.name as department, a.officer_id, a.assignee_type, a.contractor_name, a.due_at as assignment_due_at, u.email as officer_email from complaints c left join departments d on d.id=c.department_id left join complaint_assignments a on a.complaint_id=c.id and a.active left join users u on u.id=a.officer_id " + where + " and c.reference = $" + params.length, params);
  if (!found.rowCount) return res.status(404).json({error: "Record not found.", code: "NOT_FOUND"});
  const record = normalizeOperationalRecord(found.rows[0]); record.version = found.rows[0].version;
  const [history, evidence] = await Promise.all([
    query("select old_status, new_status, public_message, created_at from complaint_status_history where complaint_id = $1 order by created_at", [found.rows[0].id]),
    query("select id, mime_type, kind, visibility, created_at from complaint_evidence where complaint_id = $1 order by created_at", [found.rows[0].id]),
  ]);
  res.json({source, readOnly: false, record, history: history.rows, evidence: evidence.rows});
}));
