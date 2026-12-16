import crypto from "node:crypto";
import express from "express";
import {query, withClient} from "./db.js";
import {audit} from "./audit.js";
import {imageFromDataUrl} from "./citizen.js";
import {requireCsrf, requireOfficerScope, requireRole} from "./auth.js";
import {slaState} from "./operations.js";

export const governmentRouter = express.Router();
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const text = value => (typeof value === "string" ? value.trim() : "");
export const COMPLAINT_TRANSITIONS = Object.freeze({
  SUBMITTED: ["UNDER_REVIEW"],
  UNDER_REVIEW: [],
  ASSIGNED: ["RESOLUTION_SUBMITTED"],
  IN_PROGRESS: [],
  RESOLUTION_SUBMITTED: ["RESOLVED_AWAITING_CONFIRMATION"],
  RESOLVED_AWAITING_CONFIRMATION: ["REOPENED"],
  DISPUTED: ["UNDER_REVIEW", "REOPENED"],
  REOPENED: ["UNDER_REVIEW"],
  RESOLVED: ["CLOSED"],
  CLOSED: [],
});

const OPEN_STATUSES = "('SUBMITTED','UNDER_REVIEW','ASSIGNED','IN_PROGRESS','RESOLUTION_SUBMITTED','RESOLVED_AWAITING_CONFIRMATION','DISPUTED','REOPENED')";
const daysSince = createdAt => createdAt ? Math.max(0, Math.floor((Date.now() - new Date(createdAt).getTime()) / 86400000)) : 0;
const formatSla = row => ({...row, days_since_submission: row.days_since_submission ?? daysSince(row.created_at), sla: slaState(row.sla_due_at, row.sla_warning_at)});
async function recordEscalations(client, workspaceId) {
  const result = await client.query("select c.id, c.priority, c.status, c.sla_due_at, c.sla_warning_at, a.officer_id from complaints c left join complaint_assignments a on a.complaint_id = c.id and a.active where c.workspace_id is not distinct from $1 and c.status in " + OPEN_STATUSES, [workspaceId || null]);
  for (const row of result.rows) {
    const rules = [];
    if (row.priority === "Critical" && row.status === "SUBMITTED") rules.push(["critical_submitted", "critical", "Critical complaint requires immediate intake."]);
    if (row.priority === "High" && !row.officer_id && row.status !== "SUBMITTED") rules.push(["high_unassigned", "high", "High-priority complaint remains unassigned."]);
    if (row.sla_warning_at && new Date(row.sla_warning_at) <= new Date() && new Date(row.sla_due_at) > new Date()) rules.push(["sla_warning", "warning", "Complaint is approaching its SLA deadline."]);
    if (row.sla_due_at && new Date(row.sla_due_at) <= new Date()) rules.push(["sla_overdue", "critical", "Complaint has exceeded its SLA deadline."]);
    for (const [ruleKey, severity, body] of rules) await client.query("insert into complaint_escalations (id, complaint_id, rule_key, severity, body) values ($1,$2,$3,$4,$5) on conflict (complaint_id, rule_key) do nothing", [crypto.randomUUID(), row.id, ruleKey, severity, body]);
  }
}
// Safe to invoke repeatedly: the database uniqueness constraint makes this
// restart-safe and prevents duplicate complaint/rule escalations.
export async function processEscalations() {
  const workspaces = await query("select distinct workspace_id from complaints");
  for (const row of workspaces.rows) await withClient(client => recordEscalations(client, row.workspace_id));
}

async function complaintScope(req) {
  const found = await query("select department_id as \"departmentId\", jurisdiction_id as \"jurisdictionId\", workspace_id as \"workspaceId\" from complaints where reference = $1", [text(req.params.reference)]);
  return found.rows[0] || null;
}

async function evidenceScope(req) {
  const found = await query("select c.department_id as \"departmentId\", c.jurisdiction_id as \"jurisdictionId\", c.workspace_id as \"workspaceId\" from complaint_evidence e join complaints c on c.id = e.complaint_id where e.id = $1", [text(req.params.id)]);
  return found.rows[0] || null;
}

async function requireAssignmentPermission(req, complaint, officerId) {
  if (req.auth.user.role === "ADMIN") return true;
  if (req.auth.user.role !== "OFFICER" || officerId !== req.auth.user.id) return false;
  const allowed = await query("select 1 from officer_profiles p join officer_jurisdictions j on j.officer_id = p.user_id where p.user_id = $1 and p.department_id = $2 and p.active = true and j.jurisdiction_id = $3", [req.auth.user.id, complaint.department_id, complaint.jurisdiction_id]);
  return Boolean(allowed.rowCount);
}

governmentRouter.use((req, res, next) => { res.setHeader("Cache-Control", "no-store"); next(); });
governmentRouter.use(requireRole("OFFICER", "ADMIN"));

governmentRouter.get("/dashboard", wrap(async (req, res) => {
  const params = [req.auth.user.workspace_id || null];
  let where = "where complaints.workspace_id is not distinct from $1";
  if (req.auth.user.role === "OFFICER") {
    params.push(req.auth.user.id);
    where += " and exists (select 1 from officer_profiles p join officer_jurisdictions j on j.officer_id = p.user_id where p.user_id = $2 and p.active = true and p.department_id = complaints.department_id and j.jurisdiction_id = complaints.jurisdiction_id)";
  }
  await withClient(client => recordEscalations(client, req.auth.user.workspace_id));
  const result = await query(
    "select count(*)::int as total," +
    " count(*) filter (where status in ('SUBMITTED','UNDER_REVIEW'))::int as new," +
    " count(*) filter (where status in ('SUBMITTED','UNDER_REVIEW'))::int as pending," +
    " count(*) filter (where status in ('ASSIGNED','IN_PROGRESS','REOPENED','DISPUTED','RESOLUTION_SUBMITTED'))::int as active," +
    " count(*) filter (where status in ('ASSIGNED','IN_PROGRESS','REOPENED','DISPUTED','RESOLUTION_SUBMITTED'))::int as ongoing," +
    " count(*) filter (where status = 'RESOLUTION_SUBMITTED')::int as awaiting_verification," +
    " count(*) filter (where status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED'))::int as resolved," +
    " count(*) filter (where status = 'CLOSED')::int as closed," +
    " count(*) filter (where priority = 'Critical' and status in " + OPEN_STATUSES + ")::int as critical," +
    " count(*) filter (where sla_due_at <= now() and status in " + OPEN_STATUSES + ")::int as overdue," +
    " count(*) filter (where sla_warning_at <= now() and sla_due_at > now() and status in " + OPEN_STATUSES + ")::int as warning," +
    " count(*) filter (where status in " + OPEN_STATUSES + " and not exists (select 1 from complaint_assignments a where a.complaint_id = complaints.id and a.active))::int as unassigned" +
    " from complaints " + where,
    params,
  );
  res.json({stats: result.rows[0]});
}));

governmentRouter.get("/queue", wrap(async (req, res) => {
  const params = [req.auth.user.workspace_id || null];
  let where = "where c.workspace_id is not distinct from $1";
  if (req.auth.user.role === "OFFICER") {
    params.push(req.auth.user.id);
    where += " and exists (select 1 from officer_profiles p join officer_jurisdictions j on j.officer_id = p.user_id where p.user_id = $2 and p.active = true and p.department_id = c.department_id and j.jurisdiction_id = c.jurisdiction_id)";
  }
  const search = text(req.query.q); const status = text(req.query.status).toUpperCase(); const priority = text(req.query.priority);
  const category = text(req.query.category); const area = text(req.query.area);
  if (search) { params.push(`%${search}%`); where += ` and (c.reference ilike $${params.length} or c.category ilike $${params.length} or c.area ilike $${params.length} or c.description ilike $${params.length})`; }
  if (status) { params.push(status); where += ` and c.status = $${params.length}`; }
  if (category) { params.push(category); where += ` and c.category = $${params.length}`; }
  if (area) { params.push(area); where += ` and c.area = $${params.length}`; }
  if (["Low", "Moderate", "High", "Critical"].includes(priority)) { params.push(priority); where += ` and c.priority = $${params.length}`; }
  const sort = text(req.query.sort); const ordering = sort === "age" ? "c.created_at asc" : sort === "priority" ? "case c.priority when 'Critical' then 1 when 'High' then 2 when 'Moderate' then 3 else 4 end, c.created_at asc" : "c.sla_due_at asc nulls last, c.created_at asc";
  const result = await query("select c.reference, c.category, c.area, c.status, c.priority, c.priority_score, c.triage_reason, c.progress_percent, c.last_progress_note, c.created_at, c.sla_due_at, c.sla_warning_at, greatest(0, floor(extract(epoch from (now() - c.created_at))/86400))::int as days_since_submission, d.name as department, j.name as jurisdiction, a.officer_id, a.assignee_type, a.contractor_name, a.due_at as assignment_due_at, a.assigned_at, u.email as officer_email from complaints c left join departments d on d.id = c.department_id left join jurisdictions j on j.id = c.jurisdiction_id left join complaint_assignments a on a.complaint_id = c.id and a.active = true left join users u on u.id = a.officer_id " + where + " order by " + ordering, params);
  res.json({complaints: result.rows.map(formatSla)});
}));

governmentRouter.get("/workload", wrap(async (req, res) => {
  const params = [req.auth.user.workspace_id || null];
  let userScope = "where u.active = true and p.active = true and u.workspace_id is not distinct from $1";
  if (req.auth.user.role === "OFFICER") {
    params.push(req.auth.user.id);
    userScope += " and u.id = $2";
  }
  const result = await query(
    "select u.id, u.email, d.name as department," +
    " count(distinct case when (a.active = true or c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED')) and c.workspace_id is not distinct from $1 then c.id end)::int as assigned," +
    " count(distinct case when a.active = true and c.status in " + OPEN_STATUSES + " and c.workspace_id is not distinct from $1 then c.id end)::int as open," +
    " count(distinct case when a.active = true and c.status in ('SUBMITTED','UNDER_REVIEW','ASSIGNED','IN_PROGRESS','RESOLUTION_SUBMITTED','DISPUTED','REOPENED') and c.workspace_id is not distinct from $1 then c.id end)::int as pending," +
    " count(distinct case when a.active = true and c.sla_due_at <= now() and c.status in " + OPEN_STATUSES + " and c.workspace_id is not distinct from $1 then c.id end)::int as overdue," +
    " count(distinct case when c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and c.workspace_id is not distinct from $1 then c.id end)::int as resolved," +
    " count(distinct case when c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and c.workspace_id is not distinct from $1 then c.id end)::int as completed," +
    " round(avg(extract(epoch from (coalesce(c.closed_at, c.resolved_at, now()) - a.assigned_at))/3600) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and c.workspace_id is not distinct from $1))::int as average_resolution_hours" +
    " from users u join officer_profiles p on p.user_id = u.id left join departments d on d.id = p.department_id" +
    " left join complaint_assignments a on a.officer_id = u.id" +
    " left join complaints c on c.id = a.complaint_id " +
    userScope +
    " group by u.id, u.email, d.name order by overdue desc, pending desc, assigned desc, u.email asc",
    params,
  );
  const contractorParams = [req.auth.user.workspace_id || null];
  let contractorWhere = "where a.assignee_type = 'contractor' and coalesce(a.contractor_name, '') <> '' and c.workspace_id is not distinct from $1";
  if (req.auth.user.role === "OFFICER") {
    contractorParams.push(req.auth.user.id);
    contractorWhere += " and a.officer_id = $2";
  }
  const contractors = await query(
    "select a.contractor_name as name, d.name as department," +
    " count(distinct c.id)::int as assigned," +
    " count(distinct case when a.active = true and c.status in " + OPEN_STATUSES + " then c.id end)::int as pending," +
    " count(distinct case when a.active = true and c.sla_due_at <= now() and c.status in " + OPEN_STATUSES + " then c.id end)::int as overdue," +
    " count(distinct case when c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') then c.id end)::int as completed," +
    " round(avg(extract(epoch from (coalesce(c.closed_at, c.resolved_at, now()) - a.assigned_at))/3600) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED')))::int as average_resolution_hours" +
    " from complaint_assignments a join complaints c on c.id = a.complaint_id left join departments d on d.id = a.department_id " +
    contractorWhere +
    " group by a.contractor_name, d.name order by overdue desc, pending desc, a.contractor_name asc",
    contractorParams,
  );
  res.json({
    period: "All assigned and completed records; resolution rate is completed complaints divided by assigned complaints.",
    workloads: result.rows.map(row => ({...row, resolution_rate: row.assigned ? Math.round(row.completed * 100 / row.assigned) : 0})),
    contractors: contractors.rows.map(row => ({...row, resolution_rate: row.assigned ? Math.round(row.completed * 100 / row.assigned) : 0})),
  });
}));

governmentRouter.get("/reports", wrap(async (req, res) => {
  const params = [req.auth.user.workspace_id || null]; let where = "where c.workspace_id is not distinct from $1";
  if (req.auth.user.role === "OFFICER") {
    params.push(req.auth.user.id);
    where += " and exists (select 1 from officer_profiles p join officer_jurisdictions j on j.officer_id = p.user_id where p.user_id = $2 and p.active = true and p.department_id = c.department_id and j.jurisdiction_id = c.jurisdiction_id)";
  }
  const [summary, byCategory, byDepartment, resolvedRecords] = await Promise.all([
    query(
      "select count(*)::int as total," +
      " count(*) filter (where c.status = 'CLOSED')::int as closed," +
      " count(*) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED'))::int as resolved_total," +
      " count(*) filter (where c.status in " + OPEN_STATUSES + ")::int as open," +
      " count(*) filter (where c.sla_due_at < now() and c.status in " + OPEN_STATUSES + ")::int as overdue," +
      " round(avg(extract(epoch from (coalesce(c.closed_at, c.resolved_at) - c.created_at))/3600) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and coalesce(c.closed_at, c.resolved_at) is not null))::int as average_resolution_hours," +
      " round(percentile_cont(0.5) within group (order by extract(epoch from (coalesce(c.closed_at, c.resolved_at) - c.created_at))/3600) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and coalesce(c.closed_at, c.resolved_at) is not null))::int as median_resolution_hours," +
      " round(avg(extract(epoch from (a.first_assigned_at - c.created_at))/3600) filter (where a.first_assigned_at is not null and a.first_assigned_at >= c.created_at))::int as average_response_hours," +
      " round(percentile_cont(0.5) within group (order by extract(epoch from (a.first_assigned_at - c.created_at))/3600) filter (where a.first_assigned_at is not null and a.first_assigned_at >= c.created_at))::int as median_response_hours," +
      " count(*) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and c.sla_due_at is not null and coalesce(c.closed_at, c.resolved_at, now()) <= c.sla_due_at)::int as sla_met," +
      " count(*) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and c.sla_due_at is not null)::int as sla_checked" +
      " from complaints c left join lateral (select min(assigned_at) as first_assigned_at from complaint_assignments where complaint_id = c.id) a on true " + where,
      params,
    ),
    query("select c.category, count(*)::int as total, count(*) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED'))::int as closed, round(avg(extract(epoch from (coalesce(c.closed_at, c.resolved_at) - c.created_at))/3600) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and coalesce(c.closed_at, c.resolved_at) is not null))::int as average_resolution_hours from complaints c " + where + " group by c.category order by total desc", params),
    query("select coalesce(d.name, 'Unassigned') as department, count(*)::int as total, count(*) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED'))::int as closed, count(*) filter (where c.sla_due_at < now() and c.status in " + OPEN_STATUSES + ")::int as overdue, round(avg(extract(epoch from (coalesce(c.closed_at, c.resolved_at) - c.created_at))/3600) filter (where c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') and coalesce(c.closed_at, c.resolved_at) is not null))::int as average_resolution_hours from complaints c left join departments d on d.id=c.department_id " + where + " group by d.name order by total desc", params),
    query(
      "select c.reference, c.category, c.area, c.status, c.priority, c.created_at, c.resolved_at, c.closed_at, c.resolution_note, d.name as department, u.email as officer_email, a.contractor_name," +
      " round(extract(epoch from (a.assigned_at - c.created_at))/3600)::int as response_hours," +
      " round(extract(epoch from (coalesce(c.closed_at, c.resolved_at, c.updated_at) - c.created_at))/3600)::int as resolution_hours" +
      " from complaints c left join departments d on d.id = c.department_id left join complaint_assignments a on a.complaint_id = c.id and a.active = true left join users u on u.id = a.officer_id " +
      where + " and c.status in ('RESOLVED_AWAITING_CONFIRMATION','RESOLVED','CLOSED') order by coalesce(c.closed_at, c.resolved_at, c.updated_at) desc limit 50",
      params,
    ),
  ]);
  const row = summary.rows[0];
  res.json({
    summary: {
      ...row,
      resolution_rate: row.total ? Math.round(row.resolved_total * 100 / row.total) : 0,
      sla_compliance_rate: row.sla_checked ? Math.round(row.sla_met * 100 / row.sla_checked) : null,
    },
    byCategory: byCategory.rows,
    byDepartment: byDepartment.rows,
    resolvedRecords: resolvedRecords.rows,
  });
}));

governmentRouter.get("/briefing", wrap(async (req, res) => {
  await withClient(client => recordEscalations(client, req.auth.user.workspace_id));
  const workspace = req.auth.user.workspace_id || null;
  const [areas, pending, escalations] = await Promise.all([
    query("select coalesce(area, 'Unspecified') as area, count(*)::int as count from complaints where workspace_id is not distinct from $1 and status in " + OPEN_STATUSES + " group by area order by count desc limit 5", [workspace]),
    query("select count(*)::int as count from complaints where workspace_id is not distinct from $1 and status = 'RESOLVED_AWAITING_CONFIRMATION'", [workspace]),
    query("select e.rule_key, e.severity, e.body, c.reference, e.created_at from complaint_escalations e join complaints c on c.id = e.complaint_id where c.workspace_id is not distinct from $1 and e.acknowledged_at is null order by e.created_at desc limit 12", [workspace]),
  ]);
  res.json({areas: areas.rows, pendingCitizenConfirmations: pending.rows[0].count, escalations: escalations.rows});
}));

governmentRouter.get("/assignment-options", wrap(async (req, res) => {
  if (req.auth.user.role === "ADMIN") {
    const [departments, jurisdictions, officers] = await Promise.all([
      query("select id, code, name from departments where active = true order by name"),
      query("select id, name, kind from jurisdictions where active = true order by kind, name"),
      query("select u.id, u.email, p.department_id from users u join officer_profiles p on p.user_id = u.id where u.active = true and p.active = true order by u.email"),
    ]);
    return res.json({departments: departments.rows, jurisdictions: jurisdictions.rows, officers: officers.rows});
  }
  const profile = await query("select p.department_id from officer_profiles p where p.user_id = $1 and p.active = true", [req.auth.user.id]);
  const jurisdictions = await query("select j.id, j.name, j.kind from officer_jurisdictions oj join jurisdictions j on j.id = oj.jurisdiction_id where oj.officer_id = $1 and j.active = true order by j.kind, j.name", [req.auth.user.id]);
  const departments = profile.rowCount ? await query("select id, code, name from departments where id = $1 and active = true", [profile.rows[0].department_id]) : {rows: []};
  res.json({departments: departments.rows, jurisdictions: jurisdictions.rows, officers: profile.rowCount ? [{id: req.auth.user.id, email: req.auth.user.email, department_id: profile.rows[0].department_id}] : []});
}));

governmentRouter.get("/complaints/:reference", requireOfficerScope(complaintScope), wrap(async (req, res) => {
  const found = await query("select c.id, c.reference, c.category, c.description, c.area, c.latitude, c.longitude, c.status, c.version, c.created_at, c.updated_at, c.department_id, c.jurisdiction_id, c.priority, c.priority_score, c.priority_factors, c.priority_override, c.priority_override_reason, c.sla_due_at, c.sla_warning_at, c.sla_change_reason, c.resolution_note, c.resolution_verified_at, c.resolved_at, c.closed_at, c.progress_percent, c.last_progress_note, c.citizen_response, c.citizen_response_note, d.name as department, j.name as jurisdiction from complaints c left join departments d on d.id = c.department_id left join jurisdictions j on j.id = c.jurisdiction_id where c.reference = $1", [text(req.params.reference)]);
  if (!found.rowCount) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  const [history, assignment, evidence] = await Promise.all([
    query("select old_status, new_status, public_message, internal_note, created_at from complaint_status_history where complaint_id = $1 order by created_at", [found.rows[0].id]),
    query("select a.officer_id, a.assignee_type, a.contractor_name, a.due_at, u.email as officer_email, a.assigned_at from complaint_assignments a join users u on u.id = a.officer_id where a.complaint_id = $1 and a.active = true", [found.rows[0].id]),
    query("select id, mime_type, kind, visibility, created_at from complaint_evidence where complaint_id = $1 order by created_at", [found.rows[0].id]),
  ]);
  res.json({complaint: formatSla(found.rows[0]), history: history.rows, assignment: assignment.rows[0] || null, evidence: evidence.rows});
}));

governmentRouter.post("/complaints/:reference/priority-override", requireCsrf, requireOfficerScope(complaintScope), wrap(async (req, res) => {
  if (req.auth.user.role !== "ADMIN") return res.status(403).json({error: "Only an administrator can override a priority.", code: "FORBIDDEN"});
  const priority = text(req.body?.priority); const reason = text(req.body?.reason);
  if (!['Low', 'Moderate', 'High', 'Critical'].includes(priority) || reason.length < 8 || reason.length > 500) return res.status(400).json({error: "Choose a valid priority and provide an 8–500 character justification.", code: "INVALID_OVERRIDE"});
  const changed = await query("update complaints set priority=$2, priority_override=$2, priority_override_reason=$3, priority_overridden_by=$4, priority_overridden_at=now(), updated_at=now(), version=version+1 where reference=$1 returning reference", [text(req.params.reference), priority, reason, req.auth.user.id]);
  if (!changed.rowCount) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "complaint_priority_overridden", targetType: "complaint", targetId: text(req.params.reference), metadata: {priority, reason}});
  res.json({complaint: changed.rows[0]});
}));

governmentRouter.post("/complaints/:reference/sla", requireCsrf, requireOfficerScope(complaintScope), wrap(async (req, res) => {
  if (req.auth.user.role !== "ADMIN") return res.status(403).json({error: "Only an administrator can change an SLA deadline.", code: "FORBIDDEN"});
  const dueAt = new Date(req.body?.dueAt); const reason = text(req.body?.reason);
  if (!Number.isFinite(dueAt.getTime()) || dueAt <= new Date() || reason.length < 8 || reason.length > 500) return res.status(400).json({error: "Provide a future deadline and an 8–500 character reason.", code: "INVALID_SLA"});
  const changed = await query("update complaints set sla_due_at=$2, sla_changed_at=now(), sla_change_reason=$3, sla_changed_by=$4, updated_at=now(), version=version+1 where reference=$1 returning reference", [text(req.params.reference), dueAt, reason, req.auth.user.id]);
  if (!changed.rowCount) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "complaint_sla_changed", targetType: "complaint", targetId: text(req.params.reference), metadata: {dueAt: dueAt.toISOString(), reason}});
  res.json({complaint: changed.rows[0]});
}));

governmentRouter.get("/evidence/:id", requireOfficerScope(evidenceScope), wrap(async (req, res) => {
  const found = await query("select mime_type, bytes from complaint_evidence where id = $1", [text(req.params.id)]);
  if (!found.rowCount) return res.status(404).json({error: "Evidence not found.", code: "NOT_FOUND"});
  res.setHeader("Content-Type", found.rows[0].mime_type);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(found.rows[0].bytes);
}));

governmentRouter.post("/complaints/:reference/assignments", requireCsrf, wrap(async (req, res) => {
  const officerId = text(req.body?.officerId);
  const departmentId = text(req.body?.departmentId);
  const jurisdictionId = text(req.body?.jurisdictionId);
  const assigneeType = text(req.body?.assigneeType) === "contractor" ? "contractor" : "officer";
  const contractorName = text(req.body?.contractorName);
  const dueAtRaw = text(req.body?.dueAt);
  const dueAt = dueAtRaw ? new Date(dueAtRaw) : null;
  if (!officerId || !departmentId || !jurisdictionId) return res.status(400).json({error: "Choose an officer, department, and jurisdiction.", code: "INVALID_ASSIGNMENT"});
  if (assigneeType === "contractor" && (!contractorName || contractorName.length > 120)) return res.status(400).json({error: "Enter a contractor or field crew name (1–120 characters).", code: "INVALID_CONTRACTOR"});
  if (dueAtRaw && !Number.isFinite(dueAt?.getTime())) return res.status(400).json({error: "Provide a valid assignment due date.", code: "INVALID_DUE_DATE"});
  const result = await withClient(async client => {
    const found = await client.query("select id, status, department_id, jurisdiction_id, workspace_id from complaints where reference = $1 for update", [text(req.params.reference)]);
    if (!found.rowCount) return null;
    const complaint = found.rows[0];
    if ((complaint.workspace_id || null) !== (req.auth.user.workspace_id || null)) {
      const error = new Error("You do not have access to this resource.");
      error.status = 403;
      throw error;
    }
    if (!['SUBMITTED', 'UNDER_REVIEW', 'ASSIGNED', 'REOPENED', 'DISPUTED'].includes(complaint.status)) {
      const error = new Error("This complaint cannot be reassigned in its current status.");
      error.status = 409;
      throw error;
    }
    const eligible = await client.query("select 1 from officer_profiles p join officer_jurisdictions j on j.officer_id = p.user_id where p.user_id = $1 and p.department_id = $2 and p.active = true and j.jurisdiction_id = $3", [officerId, departmentId, jurisdictionId]);
    if (!eligible.rowCount) { const error = new Error("Officer is not authorized for that department and jurisdiction."); error.status = 400; throw error; }
    if (!(await requireAssignmentPermission(req, {...complaint, department_id: complaint.department_id || departmentId, jurisdiction_id: complaint.jurisdiction_id || jurisdictionId}, officerId))) { const error = new Error("You do not have access to this resource."); error.status = 403; throw error; }
    await client.query("update complaint_assignments set active = false, unassigned_at = now() where complaint_id = $1 and active = true", [complaint.id]);
    await client.query("update complaints set department_id = $2, jurisdiction_id = $3, sla_due_at = coalesce($4, sla_due_at), due_at = coalesce($4, due_at), status = 'ASSIGNED', version = version + 1, updated_at = now() where id = $1", [complaint.id, departmentId, jurisdictionId, dueAt]);
    await client.query("insert into complaint_assignments (id, complaint_id, officer_id, department_id, jurisdiction_id, assigned_by, assignee_type, contractor_name, due_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [crypto.randomUUID(), complaint.id, officerId, departmentId, jurisdictionId, req.auth.user.id, assigneeType, assigneeType === "contractor" ? contractorName : null, dueAt]);
    const publicMessage = assigneeType === "contractor" ? `Your complaint has been assigned to contractor ${contractorName}.` : "Your complaint has been assigned for action.";
    await client.query("insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, internal_note, actor_id) values ($1,$2,$3,'ASSIGNED',$4,$5,$6)", [crypto.randomUUID(), complaint.id, complaint.status, publicMessage, text(req.body?.note) || null, req.auth.user.id]);
    await client.query("insert into notifications (id, user_id, complaint_id, kind, body) select $1, citizen_id, id, 'assignment', $2 from complaints where id = $3", [crypto.randomUUID(), publicMessage, complaint.id]);
    return {reference: text(req.params.reference), officerId, assigneeType, contractorName: assigneeType === "contractor" ? contractorName : null};
  });
  if (!result) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "complaint_assigned", targetType: "complaint", targetId: result.reference, metadata: {assigneeType: result.assigneeType, contractorName: result.contractorName}});
  res.status(201).json({assignment: result});
}));

governmentRouter.post("/bulk-assign", requireCsrf, wrap(async (req, res) => {
  if (req.auth.user.role !== "ADMIN") return res.status(403).json({error: "Bulk assignment is available to administrators only.", code: "FORBIDDEN"});
  const references = [...new Set(Array.isArray(req.body?.references) ? req.body.references.map(text).filter(Boolean) : [])].slice(0, 100);
  const officerId = text(req.body?.officerId), departmentId = text(req.body?.departmentId), jurisdictionId = text(req.body?.jurisdictionId), note = text(req.body?.note);
  const assigneeType = text(req.body?.assigneeType) === "contractor" ? "contractor" : "officer";
  const contractorName = text(req.body?.contractorName);
  if (!references.length || !officerId || !departmentId || !jurisdictionId) return res.status(400).json({error: "Select complaints, an officer, department, and jurisdiction.", code: "INVALID_BULK_ASSIGNMENT"});
  if (assigneeType === "contractor" && (!contractorName || contractorName.length > 120)) return res.status(400).json({error: "Enter a contractor or field crew name.", code: "INVALID_CONTRACTOR"});
  const result = await withClient(async client => {
    const eligible = await client.query("select 1 from officer_profiles p join officer_jurisdictions j on j.officer_id=p.user_id where p.user_id=$1 and p.department_id=$2 and p.active and j.jurisdiction_id=$3", [officerId, departmentId, jurisdictionId]);
    if (!eligible.rowCount) { const error = new Error("Officer is not authorized for that department and jurisdiction."); error.status = 400; throw error; }
    const locked = await client.query("select id, reference, status from complaints where reference = any($1::text[]) and workspace_id is not distinct from $2 for update", [references, req.auth.user.workspace_id || null]);
    const successful = [], failed = [];
    for (const reference of references) {
      const complaint = locked.rows.find(row => row.reference === reference);
      if (!complaint) { failed.push({reference, reason: "Not found or outside your workspace."}); continue; }
      if (!['SUBMITTED', 'UNDER_REVIEW', 'ASSIGNED', 'REOPENED', 'DISPUTED'].includes(complaint.status)) { failed.push({reference, reason: "Cannot assign in current status."}); continue; }
      await client.query("update complaint_assignments set active=false, unassigned_at=now() where complaint_id=$1 and active", [complaint.id]);
      await client.query("update complaints set department_id=$2, jurisdiction_id=$3, status='ASSIGNED', version=version+1, updated_at=now() where id=$1", [complaint.id, departmentId, jurisdictionId]);
      await client.query("insert into complaint_assignments (id, complaint_id, officer_id, department_id, jurisdiction_id, assigned_by, assignee_type, contractor_name) values ($1,$2,$3,$4,$5,$6,$7,$8)", [crypto.randomUUID(), complaint.id, officerId, departmentId, jurisdictionId, req.auth.user.id, assigneeType, assigneeType === "contractor" ? contractorName : null]);
      const publicMessage = assigneeType === "contractor" ? `Your complaint has been assigned to contractor ${contractorName}.` : "Your complaint has been assigned for action.";
      await client.query("insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, internal_note, actor_id) values ($1,$2,$3,'ASSIGNED',$4,$5,$6)", [crypto.randomUUID(), complaint.id, complaint.status, publicMessage, note || null, req.auth.user.id]);
      successful.push(reference);
    }
    return {successful, failed};
  });
  await audit(req, {actorId: req.auth.user.id, action: "complaints_bulk_assigned", targetType: "complaints", targetId: result.successful.join(","), metadata: {successful: result.successful.length, failed: result.failed.length}});
  res.json(result);
}));

governmentRouter.post("/complaints/:reference/evidence", requireCsrf, requireOfficerScope(complaintScope), wrap(async (req, res) => {
  const photo = imageFromDataUrl(req.body?.photo);
  if (!photo) return res.status(400).json({error: "Upload a valid JPEG, PNG, or WebP image under 5 MB.", code: "INVALID_EVIDENCE"});
  const complaint = await query("select id from complaints where reference = $1", [text(req.params.reference)]);
  if (!complaint.rowCount) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  const id = crypto.randomUUID();
  const visibility = req.body?.shareWithCitizen === true ? "citizen_visible" : "private";
  await query("insert into complaint_evidence (id, complaint_id, uploader_id, mime_type, bytes, byte_size, sha256, kind, visibility) values ($1,$2,$3,$4,$5,$6,$7,'resolution',$8)", [id, complaint.rows[0].id, req.auth.user.id, photo.mimeType, photo.buffer, photo.buffer.length, crypto.createHash("sha256").update(photo.buffer).digest("hex"), visibility]);
  await audit(req, {actorId: req.auth.user.id, action: "resolution_evidence_added", targetType: "complaint", targetId: text(req.params.reference)});
  res.status(201).json({evidence: {id, mimeType: photo.mimeType}});
}));

governmentRouter.post("/complaints/:reference/status", requireCsrf, requireOfficerScope(complaintScope), wrap(async (req, res) => {
  const nextStatus = text(req.body?.status).toUpperCase();
  const message = text(req.body?.publicMessage);
  const internalNote = text(req.body?.internalNote);
  const resolutionNote = text(req.body?.resolutionNote);
  const version = Number(req.body?.version);
  if (!Object.values(COMPLAINT_TRANSITIONS).flat().includes(nextStatus) || !message || message.length > 500 || !Number.isInteger(version)) return res.status(400).json({error: "Provide a valid next status, public update, and current version.", code: "INVALID_TRANSITION"});
  const changed = await withClient(async client => {
    const found = await client.query("select id, citizen_id, status, version from complaints where reference = $1 for update", [text(req.params.reference)]);
    if (!found.rowCount) return null;
    const complaint = found.rows[0];
    if (!COMPLAINT_TRANSITIONS[complaint.status]?.includes(nextStatus)) { const error = new Error("That status change is not allowed."); error.status = 409; throw error; }
    if (complaint.version !== version) { const error = new Error("This complaint changed. Refresh before updating it."); error.status = 409; throw error; }
    if (["RESOLUTION_SUBMITTED", "RESOLVED_AWAITING_CONFIRMATION", "RESOLVED", "CLOSED"].includes(nextStatus)) {
      const proof = await client.query("select 1 from complaint_evidence where complaint_id = $1 and kind = 'resolution' limit 1", [complaint.id]);
      if (!proof.rowCount) { const error = new Error("Add resolution evidence before submitting work for verification."); error.status = 400; throw error; }
    }
    if (nextStatus === "RESOLVED_AWAITING_CONFIRMATION" && req.auth.user.role !== "ADMIN") { const error = new Error("An administrator must verify resolution evidence before notifying the citizen."); error.status = 403; throw error; }
    if (nextStatus === "RESOLVED_AWAITING_CONFIRMATION" && (resolutionNote.length < 8 || resolutionNote.length > 1000)) { const error = new Error("Provide an 8–1000 character resolution note for the citizen."); error.status = 400; throw error; }
    await client.query("update complaints set status = $2, resolution_note = case when $2 = 'RESOLVED_AWAITING_CONFIRMATION' then $3 else resolution_note end, resolution_verified_by = case when $2 = 'RESOLVED_AWAITING_CONFIRMATION' then $4 else resolution_verified_by end, resolution_verified_at = case when $2 = 'RESOLVED_AWAITING_CONFIRMATION' then now() else resolution_verified_at end, resolved_at = case when $2 = 'RESOLVED_AWAITING_CONFIRMATION' then now() else resolved_at end, closed_at = case when $2 = 'CLOSED' then now() else closed_at end, version = version + 1, updated_at = now() where id = $1", [complaint.id, nextStatus, resolutionNote || null, req.auth.user.id]);
    await client.query("insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, internal_note, actor_id) values ($1,$2,$3,$4,$5,$6,$7)", [crypto.randomUUID(), complaint.id, complaint.status, nextStatus, message, internalNote || null, req.auth.user.id]);
    await client.query("insert into notifications (id, user_id, complaint_id, kind, body) values ($1,$2,$3,'status',$4)", [crypto.randomUUID(), complaint.citizen_id, complaint.id, message]);
    return {reference: text(req.params.reference), status: nextStatus, version: version + 1};
  });
  if (!changed) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "complaint_status_changed", targetType: "complaint", targetId: changed.reference, metadata: {status: changed.status}});
  res.json({complaint: changed});
}));

governmentRouter.post("/complaints/:reference/progress", requireCsrf, requireOfficerScope(complaintScope), wrap(async (req, res) => {
  const progressPercent = Number(req.body?.progressPercent);
  const note = text(req.body?.note);
  const internalNote = text(req.body?.internalNote);
  if (!Number.isInteger(progressPercent) || progressPercent < 0 || progressPercent > 100 || note.length < 3 || note.length > 500) {
    return res.status(400).json({error: "Provide a 0–100 progress percentage and a 3–500 character update.", code: "INVALID_PROGRESS"});
  }
  const updated = await withClient(async client => {
    const found = await client.query("select id, citizen_id, status from complaints where reference = $1 for update", [text(req.params.reference)]);
    if (!found.rowCount) return null;
    const complaint = found.rows[0];
    if (["CLOSED"].includes(complaint.status)) { const error = new Error("Closed complaints cannot record progress updates."); error.status = 409; throw error; }
    await client.query("update complaints set progress_percent = $2, last_progress_note = $3, updated_at = now(), version = version + 1 where id = $1", [complaint.id, progressPercent, note]);
    await client.query("insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, internal_note, actor_id) values ($1,$2,$3,'IN_PROGRESS',$4,$5,$6)", [crypto.randomUUID(), complaint.id, complaint.status, `Work progress ${progressPercent}%: ${note}`, internalNote || null, req.auth.user.id]);
    await client.query("insert into notifications (id, user_id, complaint_id, kind, body) values ($1,$2,$3,'progress',$4)", [crypto.randomUUID(), complaint.citizen_id, complaint.id, `Work progress (${progressPercent}%): ${note}`]);
    return {reference: text(req.params.reference), progressPercent, lastProgressNote: note};
  });
  if (!updated) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "complaint_progress_updated", targetType: "complaint", targetId: updated.reference, metadata: {progressPercent}});
  res.json({progress: updated});
}));

governmentRouter.post("/complaints/:reference/verify-close", requireCsrf, requireOfficerScope(complaintScope), wrap(async (req, res) => {
  if (req.auth.user.role !== "ADMIN") return res.status(403).json({error: "Only an authorized verifying officer can verify and close cases.", code: "FORBIDDEN"});
  const resolutionNote = text(req.body?.resolutionNote);
  const publicMessage = text(req.body?.publicMessage) || "Completion proof verified and case closed.";
  const version = Number(req.body?.version);
  const awaitCitizen = req.body?.awaitCitizenConfirmation === true;
  if (resolutionNote.length < 8 || resolutionNote.length > 1000 || !Number.isInteger(version)) {
    return res.status(400).json({error: "Provide an 8–1000 character verification note and current version.", code: "INVALID_VERIFICATION"});
  }
  const changed = await withClient(async client => {
    const found = await client.query("select id, citizen_id, status, version from complaints where reference = $1 for update", [text(req.params.reference)]);
    if (!found.rowCount) return null;
    const complaint = found.rows[0];
    if (!["RESOLUTION_SUBMITTED", "RESOLVED_AWAITING_CONFIRMATION", "RESOLVED"].includes(complaint.status)) {
      const error = new Error("Submit completion proof before verifying and closing the case.");
      error.status = 409;
      throw error;
    }
    if (complaint.version !== version) { const error = new Error("This complaint changed. Refresh before verifying it."); error.status = 409; throw error; }
    const proof = await client.query("select 1 from complaint_evidence where complaint_id = $1 and kind = 'resolution' limit 1", [complaint.id]);
    if (!proof.rowCount) { const error = new Error("Completion proof is required before closing this case."); error.status = 400; throw error; }
    const nextStatus = awaitCitizen ? "RESOLVED_AWAITING_CONFIRMATION" : "CLOSED";
    await client.query(
      "update complaints set status = $2, progress_percent = 100, resolution_note = $3, resolution_verified_by = $4, resolution_verified_at = now(), resolved_at = coalesce(resolved_at, now()), closed_at = case when $2 = 'CLOSED' then now() else closed_at end, version = version + 1, updated_at = now() where id = $1",
      [complaint.id, nextStatus, resolutionNote, req.auth.user.id],
    );
    await client.query("insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, actor_id) values ($1,$2,$3,$4,$5,$6)", [crypto.randomUUID(), complaint.id, complaint.status, nextStatus, publicMessage, req.auth.user.id]);
    await client.query("insert into notifications (id, user_id, complaint_id, kind, body) values ($1,$2,$3,'status',$4)", [crypto.randomUUID(), complaint.citizen_id, complaint.id, publicMessage]);
    return {reference: text(req.params.reference), status: nextStatus, version: version + 1};
  });
  if (!changed) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "complaint_verified_closed", targetType: "complaint", targetId: changed.reference, metadata: {status: changed.status}});
  res.json({complaint: changed});
}));

governmentRouter.post("/complaints/:reference/rework", requireCsrf, requireOfficerScope(complaintScope), wrap(async (req, res) => {
  if (req.auth.user.role !== "ADMIN") return res.status(403).json({error: "Only an administrator can return work for rework.", code: "FORBIDDEN"});
  const note = text(req.body?.note);
  const version = Number(req.body?.version);
  if (note.length < 5 || note.length > 500 || !Number.isInteger(version)) {
    return res.status(400).json({error: "Provide a 5–500 character rework reason and current version.", code: "INVALID_REWORK"});
  }
  const changed = await withClient(async client => {
    const found = await client.query("select id, citizen_id, status, version from complaints where reference = $1 for update", [text(req.params.reference)]);
    if (!found.rowCount) return null;
    const complaint = found.rows[0];
    if (!["RESOLUTION_SUBMITTED", "RESOLVED_AWAITING_CONFIRMATION", "DISPUTED"].includes(complaint.status)) {
      const error = new Error("Only submitted or disputed resolutions can be returned for rework.");
      error.status = 409;
      throw error;
    }
    if (complaint.version !== version) { const error = new Error("This complaint changed. Refresh before updating it."); error.status = 409; throw error; }
    await client.query("update complaints set status = 'ASSIGNED', updated_at = now(), version = version + 1 where id = $1", [complaint.id]);
    await client.query("insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, internal_note, actor_id) values ($1,$2,$3,'ASSIGNED',$4,$5,$6)", [crypto.randomUUID(), complaint.id, complaint.status, "Additional field verification requested before closing.", note, req.auth.user.id]);
    return {reference: text(req.params.reference), status: "ASSIGNED", version: version + 1};
  });
  if (!changed) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "complaint_returned_for_rework", targetType: "complaint", targetId: changed.reference});
  res.json({complaint: changed});
}));
