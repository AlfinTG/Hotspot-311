import crypto from "node:crypto";
import express from "express";
import {query, withClient} from "./db.js";
import {audit} from "./audit.js";
import {requireCsrf, requireRole} from "./auth.js";
import {ordinal, ruleFor} from "../triage.js";
import {priorityFrom, slaFor} from "./operations.js";
import {CITIZEN_COMPLAINT_CATEGORIES, categoryForId} from "./citizen-categories.js";
import {classifyCitizenImage, imageCacheKey} from "./citizen-image-classifier.js";

export const citizenRouter = express.Router();
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const text = value => (typeof value === "string" ? value.trim() : "");
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const classificationHits = new Map();
const classificationCache = new Map();

function classificationAllowed(req) {
  const key = `${req.auth.user.id}:${req.ip || req.socket?.remoteAddress || "unknown"}`;
  const now = Date.now(); const hits = (classificationHits.get(key) || []).filter(at => now - at < 60_000);
  if (hits.length >= 6) return false;
  hits.push(now); classificationHits.set(key, hits);
  if (classificationHits.size > 5000) classificationHits.clear();
  return true;
}

export function imageFromDataUrl(value) {
  const match = typeof value === "string" && value.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!match || match[2].length % 4 !== 0) return null;
  const buffer = Buffer.from(match[2], "base64");
  if (!buffer.length || buffer.length > MAX_IMAGE_BYTES || buffer.toString("base64").replace(/=+$/, "") !== match[2].replace(/=+$/, "")) return null;
  const magic = buffer.subarray(0, 12);
  const detected = (magic[0] === 0xff && magic[1] === 0xd8 && magic[2] === 0xff) ? "image/jpeg"
    : (magic[0] === 0x89 && magic[1] === 0x50 && magic[2] === 0x4e && magic[3] === 0x47) ? "image/png"
    : (magic[0] === 0x52 && magic[1] === 0x49 && magic[2] === 0x46 && magic[3] === 0x46 && magic[8] === 0x57 && magic[9] === 0x45 && magic[10] === 0x42 && magic[11] === 0x50) ? "image/webp"
    : null;
  return detected === match[1] ? {buffer, mimeType: detected} : null;
}

function reference() {
  return `CIV-${new Date().getUTCFullYear()}-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;
}

citizenRouter.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
citizenRouter.use(requireRole("CITIZEN"));

citizenRouter.get("/complaint-categories", (req, res) => res.json({categories: CITIZEN_COMPLAINT_CATEGORIES}));

citizenRouter.post("/complaints/classify-image", requireCsrf, wrap(async (req, res) => {
  if (req.body?.consent !== true) return res.status(400).json({error: "Confirm optional AI photo processing before requesting a suggestion.", code: "CONSENT_REQUIRED"});
  const photo = imageFromDataUrl(req.body?.photo);
  if (!photo) return res.status(400).json({error: "Photo must be a valid JPEG, PNG, or WebP image under 5 MB.", code: "INVALID_EVIDENCE"});
  if (!classificationAllowed(req)) return res.status(429).json({error: "Too many photo suggestions. Choose a category manually and try again later.", code: "RATE_LIMITED"});
  const key = imageCacheKey(req.auth.user.id, photo.buffer); const cached = classificationCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return res.json({...cached.value, cached: true});
  const result = await classifyCitizenImage({buffer: photo.buffer, mimeType: photo.mimeType});
  if (!result.available) return res.status(503).json({error: result.reason, fallback: true, code: "CLASSIFIER_UNAVAILABLE"});
  const category = categoryForId(result.classification.category_id);
  const response = {suggestion: {...result.classification, category_label: category?.label || null}, provider: result.provider, model: result.model, cached: false};
  classificationCache.set(key, {value: response, expiresAt: Date.now() + 10 * 60_000});
  if (classificationCache.size > 1000) classificationCache.clear();
  await audit(req, {actorId: req.auth.user.id, action: "citizen_image_category_suggested", targetType: "complaint_image", metadata: {categoryId: result.classification.category_id, manualReview: result.classification.requires_manual_review, provider: result.provider, model: result.model}});
  res.json(response);
}));

citizenRouter.get("/dashboard", wrap(async (req, res) => {
  const [counts, recent] = await Promise.all([
    query("select count(*)::int as total, count(*) filter (where status in ('SUBMITTED','UNDER_REVIEW'))::int as submitted," +
      " count(*) filter (where status in ('ASSIGNED','IN_PROGRESS','RESOLUTION_SUBMITTED','REOPENED','DISPUTED'))::int as in_progress," +
      " count(*) filter (where status = 'RESOLVED_AWAITING_CONFIRMATION')::int as awaiting_confirmation," +
      " count(*) filter (where status in ('RESOLVED','RESOLVED_AWAITING_CONFIRMATION','CLOSED'))::int as resolved from complaints where citizen_id = $1", [req.auth.user.id]),
    query("select reference, category, area, status, priority, progress_percent, created_at, resolved_at, closed_at, greatest(0, floor(extract(epoch from (now() - created_at))/86400))::int as days_since_submission from complaints where citizen_id = $1 order by created_at desc limit 5", [req.auth.user.id]),
  ]);
  res.json({stats: counts.rows[0], recent: recent.rows});
}));

citizenRouter.post("/complaints", requireCsrf, wrap(async (req, res) => {
  const category = text(req.body?.category);
  const description = text(req.body?.description);
  const area = text(req.body?.area);
  const key = text(req.get("idempotency-key"));
  const latitude = Number(req.body?.latitude);
  const longitude = Number(req.body?.longitude);
  const photo = req.body?.photo ? imageFromDataUrl(req.body.photo) : null;
  if (!key || key.length > 128) return res.status(400).json({error: "Include a valid idempotency key.", code: "IDEMPOTENCY_REQUIRED"});
  if (!CITIZEN_COMPLAINT_CATEGORIES.some(item => item.label === category) || !description || description.length < 3 || description.length > 1000 || !area || area.length > 160) {
    return res.status(400).json({error: "Enter a category, area, and 3–1000 character description.", code: "INVALID_COMPLAINT"});
  }
  if (req.body?.photo && !photo) return res.status(400).json({error: "Photo must be a valid JPEG, PNG, or WebP image under 5 MB.", code: "INVALID_EVIDENCE"});
  if ((Number.isFinite(latitude) && !Number.isFinite(longitude)) || (!Number.isFinite(latitude) && Number.isFinite(longitude)) ||
      (Number.isFinite(latitude) && (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180))) {
    return res.status(400).json({error: "The selected location is not valid.", code: "INVALID_LOCATION"});
  }
  const requestHash = crypto.createHash("sha256").update(JSON.stringify({category, description, area, latitude, longitude, photo: photo?.buffer.length || 0})).digest("hex");
  const created = await withClient(async client => {
    const previous = await client.query("select request_hash, response from idempotency_keys where user_id = $1 and endpoint = 'citizen_complaints' and key = $2 and expires_at > now() for update", [req.auth.user.id, key]);
    if (previous.rowCount) {
      if (previous.rows[0].request_hash !== requestHash) {
        const error = new Error("Reuse an idempotency key only with the same complaint.");
        error.status = 409;
        error.code = "IDEMPOTENCY_CONFLICT";
        throw error;
      }
      return {replayed: true, ...previous.rows[0].response};
    }
    const id = crypto.randomUUID();
    const repeats = await client.query("select count(*)::int as n from complaints where category = $1 and area = $2 and created_at >= now() - interval '30 days'", [category, area]);
    const areaReports = await client.query("select count(*)::int as n from complaints where area = $1 and created_at >= now() - interval '30 days'", [area]);
    const repeatCount = repeats.rows[0].n + 1;
    const rule = ruleFor(category);
    const createdAt = new Date();
    const calculated = priorityFrom({category, createdAt, repeatCount, areaCount: areaReports.rows[0].n + 1});
    const priority = calculated.level;
    const triageReason = `${priority} ${calculated.score}/100: ${ordinal(repeatCount)} ${rule.label} report in ${area} this month`;
    const sla = slaFor({category, priority, createdAt});
    // The isolated showcase workspace has one approved service scope, so new
    // demo reports are visible to its officer immediately. Other workspaces
    // remain unassigned until an administrator performs intake triage.
    const demoScope = await client.query(
      "select d.id as department_id, j.id as jurisdiction_id from workspaces w" +
      " join departments d on d.code = 'DEMO-OPS' and d.active = true" +
      " join jurisdictions j on j.name = 'Demo District' and j.kind = 'demo' and j.active = true" +
      " where w.id = $1 and w.is_demo = true limit 1",
      [req.auth.user.workspace_id || null],
    );
    const departmentId = demoScope.rows[0]?.department_id || null;
    const jurisdictionId = demoScope.rows[0]?.jurisdiction_id || null;
    const complaint = await client.query(
      "insert into complaints (id, reference, citizen_id, workspace_id, category, description, area, latitude, longitude, status, priority, priority_score, priority_factors, triage_reason, due_at, sla_due_at, sla_warning_at, department_id, jurisdiction_id, created_at)" +
      " values ($1,$2,$3,$4,$5,$6,$7,$8,$9,'SUBMITTED',$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18,$19) returning reference, category, description, area, latitude, longitude, status, priority, priority_score, sla_due_at, created_at",
      [id, reference(), req.auth.user.id, req.auth.user.workspace_id || null, category, description, area, Number.isFinite(latitude) ? latitude : null, Number.isFinite(longitude) ? longitude : null, priority, calculated.score, JSON.stringify(calculated.factors), triageReason, sla.dueAt, sla.dueAt, sla.warningAt, departmentId, jurisdictionId, createdAt],
    );
    await client.query("insert into complaint_status_history (id, complaint_id, new_status, public_message, actor_id) values ($1,$2,'SUBMITTED',$3,$4)",
      [crypto.randomUUID(), id, "Your complaint was submitted.", req.auth.user.id]);
    if (photo) {
      await client.query("insert into complaint_evidence (id, complaint_id, uploader_id, mime_type, bytes, byte_size, sha256) values ($1,$2,$3,$4,$5,$6,$7)",
        [crypto.randomUUID(), id, req.auth.user.id, photo.mimeType, photo.buffer, photo.buffer.length, crypto.createHash("sha256").update(photo.buffer).digest("hex")]);
    }
    const response = {ok: true, complaint: complaint.rows[0]};
    await client.query("insert into idempotency_keys (user_id, endpoint, key, request_hash, response, expires_at) values ($1,'citizen_complaints',$2,$3,$4::jsonb,now() + interval '24 hours')", [req.auth.user.id, key, requestHash, JSON.stringify(response)]);
    return response;
  });
  if (!created.replayed) await audit(req, {actorId: req.auth.user.id, action: "citizen_complaint_submitted", targetType: "complaint", targetId: created.complaint.reference});
  res.status(created.replayed ? 200 : 201).json(created);
}));

citizenRouter.get("/complaints", wrap(async (req, res) => {
  const result = await query(
    "select c.reference, c.category, c.description, c.area, c.status, c.priority, c.progress_percent, c.last_progress_note, c.resolution_note, c.created_at, c.updated_at, c.resolved_at, c.closed_at, d.name as department," +
    " greatest(0, floor(extract(epoch from (now() - c.created_at))/86400))::int as days_since_submission," +
    " (c.status in ('RESOLVED','RESOLVED_AWAITING_CONFIRMATION','CLOSED')) as is_resolved" +
    " from complaints c left join departments d on d.id = c.department_id where c.citizen_id = $1 order by c.created_at desc",
    [req.auth.user.id],
  );
  res.json({complaints: result.rows});
}));

citizenRouter.get("/complaints/:reference", wrap(async (req, res) => {
  const found = await query(
    "select c.id, c.reference, c.category, c.description, c.area, c.latitude, c.longitude, c.status, c.priority, c.progress_percent, c.last_progress_note, c.resolution_note, c.created_at, c.updated_at, c.resolved_at, c.closed_at, d.name as department, a.contractor_name," +
    " greatest(0, floor(extract(epoch from (now() - c.created_at))/86400))::int as days_since_submission," +
    " (c.status in ('RESOLVED','RESOLVED_AWAITING_CONFIRMATION','CLOSED')) as is_resolved" +
    " from complaints c left join departments d on d.id = c.department_id left join complaint_assignments a on a.complaint_id = c.id and a.active = true where c.reference = $1 and c.citizen_id = $2",
    [text(req.params.reference), req.auth.user.id],
  );
  if (!found.rowCount) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  const [history, evidence] = await Promise.all([
    query("select old_status, new_status, public_message, created_at from complaint_status_history where complaint_id = $1 order by created_at", [found.rows[0].id]),
    query("select id, mime_type, kind, created_at from complaint_evidence where complaint_id = $1 and (kind = 'report' or visibility = 'citizen_visible') order by created_at", [found.rows[0].id]),
  ]);
  res.json({complaint: found.rows[0], history: history.rows, evidence: evidence.rows});
}));

citizenRouter.get("/evidence/:id", wrap(async (req, res) => {
  const result = await query("select e.mime_type, e.bytes from complaint_evidence e join complaints c on c.id = e.complaint_id where e.id = $1 and c.citizen_id = $2 and (e.kind = 'report' or e.visibility = 'citizen_visible')", [text(req.params.id), req.auth.user.id]);
  if (!result.rowCount) return res.status(404).json({error: "Evidence not found.", code: "NOT_FOUND"});
  res.setHeader("Content-Type", result.rows[0].mime_type);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, no-store");
  res.send(result.rows[0].bytes);
}));

citizenRouter.post("/complaints/:reference/resolution-response", requireCsrf, wrap(async (req, res) => {
  const response = text(req.body?.response).toUpperCase();
  const note = text(req.body?.note);
  if (!["CONFIRMED", "DISPUTED"].includes(response) || note.length > 1000) return res.status(400).json({error: "Provide a valid resolution response.", code: "INVALID_RESPONSE"});
  const changed = await withClient(async client => {
    const found = await client.query("select id, status, version from complaints where reference=$1 and citizen_id=$2 for update", [text(req.params.reference), req.auth.user.id]);
    if (!found.rowCount) return null;
    if (found.rows[0].status !== "RESOLVED_AWAITING_CONFIRMATION") { const error = new Error("This complaint is not awaiting your resolution response."); error.status = 409; throw error; }
    const nextStatus = response === "CONFIRMED" ? "CLOSED" : "DISPUTED";
    const message = response === "CONFIRMED" ? "The citizen confirmed the resolution. The case is now closed." : "The citizen disputed the resolution. The case was routed for review.";
    await client.query("update complaints set status=$2, citizen_response=$3, citizen_response_note=$4, citizen_responded_at=now(), closed_at=case when $2='CLOSED' then now() else closed_at end, version=version+1, updated_at=now() where id=$1", [found.rows[0].id, nextStatus, response, note || null]);
    await client.query("insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, internal_note, actor_id) values ($1,$2,$3,$4,$5,$6,$7)", [crypto.randomUUID(), found.rows[0].id, found.rows[0].status, nextStatus, message, note || null, req.auth.user.id]);
    return {reference: text(req.params.reference), status: nextStatus};
  });
  if (!changed) return res.status(404).json({error: "Complaint not found.", code: "NOT_FOUND"});
  await audit(req, {actorId: req.auth.user.id, action: "citizen_resolution_response", targetType: "complaint", targetId: changed.reference, metadata: {response}});
  res.json({complaint: changed});
}));

citizenRouter.get("/notifications", wrap(async (req, res) => {
  const result = await query("select n.id, n.kind, n.body, n.read_at, n.created_at, c.reference from notifications n left join complaints c on c.id = n.complaint_id where n.user_id = $1 order by n.created_at desc limit 100", [req.auth.user.id]);
  res.json({notifications: result.rows});
}));

citizenRouter.patch("/notifications/:id/read", requireCsrf, wrap(async (req, res) => {
  const result = await query("update notifications set read_at = coalesce(read_at, now()) where id = $1 and user_id = $2 returning id, read_at", [text(req.params.id), req.auth.user.id]);
  if (!result.rowCount) return res.status(404).json({error: "Notification not found.", code: "NOT_FOUND"});
  res.json({notification: result.rows[0]});
}));

citizenRouter.get("/account", (req, res) => res.json({user: {id: req.auth.user.id, email: req.auth.user.email, emailVerified: Boolean(req.auth.user.email_verified_at)}}));
