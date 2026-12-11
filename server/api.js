// The API. One service is the only thing that writes records.
import fs from "node:fs/promises";
import express from "express";
import {query, withClient, databaseConfigured} from "./db.js";
import {DATA_FILE, seedFromCsv} from "./seed.js";
import {getSyncStatus, syncLiveFeed} from "./sync.js";
import {normalizeCase} from "../normalize.js";

import fsSync from "node:fs";

function loadComplaintTypes() {
  try {
    const text = fsSync.readFileSync(new URL("../data/requests.csv", import.meta.url), "utf8");
    const lines = text.split(/\r?\n/);
    const header = lines[0].split(",");
    const idx = header.findIndex(h => h.trim().toLowerCase() === "complaint type" || h.trim().toLowerCase() === "problem");
    // requests.csv header: Unique Key,Created Date,Closed Date,Agency,Problem,Borough,Status
    const problemIdx = 4;
    const set = new Set();
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(",");
      const p = (cols[problemIdx] || "").trim();
      if (p) set.add(p);
    }
    const types = [...set];
    if (!types.includes("other")) types.push("other");
    return types;
  } catch {
    return ["other"];
  }
}
const COMPLAINT_TYPES = loadComplaintTypes();

export const api = express.Router();

const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const text = value => (typeof value === "string" ? value.trim() : "");

const photoHits = new Map();
function photoRateLimited(address) {
  const now = Date.now();
  const list = (photoHits.get(address) || []).filter(at => now - at < 60_000);
  if (list.length >= 10) return true;
  list.push(now);
  photoHits.set(address, list);
  if (photoHits.size > 5000) photoHits.clear();
  return false;
}

const AGE_RANGES = {"0-2": [0, 2], "3-7": [3, 7], "8-30": [8, 30], "30+": [31, null]};

function buildWhere(source) {
  const where = [];
  const params = [];
  const borough = text(source.borough);
  const problem = text(source.problem);
  const status = text(source.status);
  const day = text(source.day);
  const q = text(source.q);
  const age = AGE_RANGES[text(source.age)] ? text(source.age) : "";
  const owner = text(source.owner) === "none" ? "none" : "";
  const due = text(source.due) === "past" ? "past" : "";
  const closedDay = /^\d{4}-\d{2}-\d{2}$/.test(text(source.closedDay)) ? text(source.closedDay) : "";

  if (borough) {
    params.push(borough);
    where.push("borough = $" + params.length);
  }
  if (problem) {
    params.push(problem);
    where.push("problem = $" + params.length);
  }
  if (status === "open") where.push("closed is null");
  if (status === "closed") where.push("closed is not null");
  if (day) {
    params.push(day);
    where.push("opened >= $" + params.length + "::date and opened < ($" + params.length + "::date + interval '1 day')");
  }
  if (q) {
    params.push("%" + q + "%");
    const at = params.length;
    where.push("(key ilike $" + at + " or problem ilike $" + at + " or agency ilike $" + at + " or borough ilike $" + at + ")");
  }
  if (age) {
    const [low, high] = AGE_RANGES[age];
    where.push("closed is null");
    const ageSql = "floor(extract(epoch from ((select max(opened) from cases) - opened)) / 86400)";
    where.push(high === null ? ageSql + " >= " + low : ageSql + " between " + low + " and " + high);
  }
  if (owner === "none") {
    where.push("closed is null and not exists (select 1 from work_items w where w.case_key = cases.key" +
      " and coalesce(w.owner, '') <> '')");
  }
  if (due === "past") {
    where.push("closed is null and exists (select 1 from work_items w where w.case_key = cases.key" +
      " and w.state <> 'closed' and w.due is not null" +
      " and w.due < (select coalesce(max(opened)::date, current_date) from cases))");
  }
  if (closedDay) {
    params.push(closedDay);
    where.push("closed >= $" + params.length + "::date and closed < ($" + params.length + "::date + interval '1 day')");
  }
  return {
    whereSql: where.length ? "where " + where.join(" and ") : "",
    params,
    filter: {borough, problem, status: status === "open" || status === "closed" ? status : "all",
      day, q, age, owner, due, closedDay},
  };
}

function rankRows(rows, nameKey) {
  return rows.sort((left, right) => {
    if (left[nameKey] === "Unknown" && right[nameKey] !== "Unknown") return 1;
    if (right[nameKey] === "Unknown" && left[nameKey] !== "Unknown") return -1;
    return right.open - left.open || right.total - left.total ||
      String(left[nameKey]).localeCompare(String(right[nameKey]));
  });
}

function topProblem(entries) {
  let best = null;
  for (const entry of entries) {
    if (!best || entry.total > best.total ||
      (entry.total === best.total && entry.problem.localeCompare(best.problem) < 0)) {
      best = entry;
    }
  }
  return best;
}

api.get("/health", wrap(async (req, res) => {
  if (!databaseConfigured()) {
    return res.json({ok: true, db: false, detail: "DATABASE_URL is not set."});
  }
  try {
    await query("select 1");
    res.json({ok: true, db: true});
  } catch (error) {
    res.json({ok: true, db: false, detail: "The database did not answer: " + error.message});
  }
}));

api.post("/seed", wrap(async (req, res) => {
  const result = await seedFromCsv();
  res.json({ok: true, ...result});
}));

let csvWriteQueue = Promise.resolve();
const recentSubmissions = new Map();

function formatUsTimestamp(date) {
  const pad = n => String(n).padStart(2, "0");
  const m = pad(date.getUTCMonth() + 1);
  const d = pad(date.getUTCDate());
  const y = date.getUTCFullYear();
  let h = date.getUTCHours();
  const period = h >= 12 ? "PM" : "AM";
  h = h % 12 || 12;
  return `${m}/${d}/${y} ${pad(h)}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} ${period}`;
}

function csvCell(value) {
  const s = String(value ?? "");
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

api.post("/complaints", wrap(async (req, res) => {
  const body = req.body || {};
  const borough = text(body.borough);
  const problem = text(body.problem);
  const description = text(body.description);
  const idempotencyKey = text(body.idempotencyKey);
  const lat = Number.isFinite(Number(body.latitude)) ? Number(body.latitude) : null;
  const lon = Number.isFinite(Number(body.longitude)) ? Number(body.longitude) : null;

  if (!borough) return res.status(400).json({error: "Choose a ward or borough."});
  if (!problem) return res.status(400).json({error: "Choose a complaint type."});
  if (!description || description.length < 3) {
    return res.status(400).json({error: "Write a short description (at least 3 characters)."});
  }
  if (description.length > 1000) {
    return res.status(400).json({error: "Keep the description under 1000 characters."});
  }

  const dedupKey = idempotencyKey || `${borough}|${problem}|${description}`.toLowerCase();
  const now = Date.now();
  const prior = recentSubmissions.get(dedupKey);
  if (prior && now - prior.at < 60_000) {
    return res.status(409).json({error: "This complaint was already submitted.", key: prior.key});
  }

  const nowDate = new Date(now);
  const key = "CIT-" + now.toString(36).toUpperCase() + "-" + Math.random().toString(36).slice(2, 6).toUpperCase();
  const createdUs = formatUsTimestamp(nowDate);
  const agency = "Citizen Portal";
  const status = "Open";

  // Append only the 7 public columns to data/requests.csv (never private contact details).
  const csvLine = [key, createdUs, "", agency, problem, borough, status].map(csvCell).join(",") + "\n";
  await (csvWriteQueue = csvWriteQueue.then(async () => {
    const existing = await fs.readFile(DATA_FILE, "utf8");
    const prefix = existing.length && !existing.endsWith("\n") ? "\n" : "";
    await fs.appendFile(DATA_FILE, prefix + csvLine, "utf8");
  }));

  const persistedTo = ["csv"];
  if (databaseConfigured()) {
    await withClient(async client => {
      await client.query(
        "insert into cases (key, opened, closed, agency, problem, borough, status, source)" +
        " values ($1,$2,null,$3,$4,$5,$6,'citizen')",
        [key, nowDate, agency, problem, borough, status],
      );
      await client.query(
        "insert into history (case_key, action, old_state, new_state, note, \"by\")" +
        " values ($1,'citizen_submitted',null,'open',$2,'Citizen Portal')",
        [key, description],
      );
    });
    persistedTo.push("database");
  }

  recentSubmissions.set(dedupKey, {key, at: now});
  const normalized = normalizeCase({
    key,
    opened: createdUs,
    closed: "",
    agency,
    problem,
    borough,
    status,
    title: description,
    ...(lat !== null && lon !== null ? {latitude: lat, longitude: lon} : {}),
  }, "citizen");

  res.status(201).json({ok: true, key, case: normalized, persistedTo});
}));

function detectImageMime(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
  if (buffer.length >= 6 && buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46) return "image/gif";
  if (buffer.length >= 12 && buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return "image/webp";
  return null;
}

async function handleAnalyzePhoto(req, res) {
  const address = req.ip || req.socket?.remoteAddress || "unknown";
  if (photoRateLimited(address)) {
    return res.status(429).json({error: "Too many photo reads. Wait a minute and try again.", fallback: true});
  }

  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({error: "We could not read the photo, so please pick the type yourself.", fallback: true});
  }

  const body = req.body || {};
  let base64 = null;
  let mimeType = null;
  const image = body.image;
  if (typeof image === "string") {
    const match = image.match(/^data:([^;]+);base64,(.+)$/);
    if (match) {
      mimeType = match[1];
      base64 = match[2];
    } else {
      base64 = image;
      mimeType = body.mimeType;
    }
  } else if (image && typeof image === "object") {
    base64 = image.data || image.base64 || null;
    mimeType = image.mimeType || body.mimeType || null;
  }

  if (!base64) return res.status(400).json({error: "No photo was sent.", fallback: true});

  let buffer;
  try {
    buffer = Buffer.from(base64, "base64");
  } catch {
    return res.status(400).json({error: "The photo could not be read.", fallback: true});
  }
  if (!buffer.length) return res.status(400).json({error: "The photo is empty.", fallback: true});
  if (buffer.length > 5 * 1024 * 1024) {
    return res.status(400).json({error: "The photo is over 5 MB.", fallback: true});
  }

  const detected = detectImageMime(buffer);
  if (!detected) return res.status(400).json({error: "That file is not an image.", fallback: true});
  mimeType = detected;
  // re-encode base64 from buffer to be safe
  base64 = buffer.toString("base64");

  const instruction =
    "This is a city 311 photo. Pick the closest type from this list: " +
    COMPLAINT_TYPES.join(", ") + ". " +
    "If the photo does not show a city problem, type is \"other\" and say so in the sentence. " +
    "Never guess a place. Describe only what you see. " +
    "Return JSON with type, severity, sentence. Sentence: one plain sentence, at most 20 words, in the citizen's voice, no jargon.";

  const schema = {
    type: "object",
    properties: {
      type: {type: "string", enum: COMPLAINT_TYPES},
      severity: {type: "string", enum: ["high", "medium", "low"]},
      sentence: {type: "string"},
    },
    required: ["type", "severity", "sentence"],
  };

  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {"Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY},
      body: JSON.stringify({
        contents: [{parts: [{text: instruction}, {inlineData: {mimeType, data: base64}}]}],
        generationConfig: {responseMimeType: "application/json", responseSchema: schema, temperature: 0},
      }),
    });
  } catch {
    return res.status(502).json({error: "We could not read the photo, so please pick the type yourself.", fallback: true});
  }
  if (!response.ok) {
    return res.status(502).json({error: "We could not read the photo, so please pick the type yourself.", fallback: true});
  }
  let data;
  try {
    data = await response.json();
  } catch {
    return res.status(502).json({error: "We could not read the photo, so please pick the type yourself.", fallback: true});
  }
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return res.status(502).json({error: "We could not read the photo, so please pick the type yourself.", fallback: true});
  }
  const type = COMPLAINT_TYPES.includes(parsed.type) ? parsed.type : "other";
  const severity = ["high", "medium", "low"].includes(parsed.severity) ? parsed.severity : "medium";
  const sentence = typeof parsed.sentence === "string" ? parsed.sentence : "";
  res.json({ok: true, type, severity, sentence});
}

api.post("/analyze-photo", wrap(handleAnalyzePhoto));
api.post("/photo", wrap(handleAnalyzePhoto));
api.post("/read-photo", wrap(handleAnalyzePhoto));
api.post("/describe-photo", wrap(handleAnalyzePhoto));

api.get("/sync/status", wrap(async (req, res) => {
  res.json(getSyncStatus());
}));

api.post("/sync", wrap(async (req, res) => {
  const result = await syncLiveFeed();
  res.status(result.ok ? 200 : 502).json(result);
}));

api.get("/summary", wrap(async (req, res) => {
  const {whereSql, params, filter} = buildWhere(req.query);
  const dayWhere = whereSql ? whereSql + " and opened is not null" : "where opened is not null";
  const asOfResult = await query("select max(opened) as as_of from cases");
  const asOf = asOfResult.rows[0].as_of;
  const asOfParam = "$" + (params.length + 1);
  const ageWhere = (whereSql ? whereSql + " and" : "where") + " closed is null and opened is not null";
  const openWhere = (whereSql ? whereSql + " and" : "where") + " closed is null";

  const [totalsResult, boroughResult, groupedResult, problemResult, dayResult, ageResult, deskResult, closedResult] = await Promise.all([
    query(
      "select count(*)::int as total," +
      " count(*) filter (where closed is null)::int as open," +
      " count(*) filter (where closed is not null)::int as closed," +
      " percentile_cont(0.5) within group (order by extract(epoch from (closed - opened)) / 3600.0)" +
      "   filter (where closed is not null and closed >= opened) as median_hours," +
      " percentile_cont(0.5) within group (order by extract(epoch from (" + asOfParam + "::timestamptz - opened)) / 86400.0)" +
      "   filter (where closed is null and opened is not null) as median_age_days" +
      " from cases " + whereSql,
      [...params, asOf],
    ),
    query(
      "select borough, count(*)::int as total," +
      " count(*) filter (where closed is null)::int as open," +
      " count(*) filter (where closed is not null)::int as closed" +
      " from cases " + whereSql + " group by borough",
      params,
    ),
    query(
      "select borough, problem, count(*)::int as total," +
      " count(*) filter (where closed is null)::int as open" +
      " from cases " + whereSql + " group by borough, problem",
      params,
    ),
    query(
      "select problem, count(*)::int as total," +
      " count(*) filter (where closed is null)::int as open," +
      " count(*) filter (where closed is not null)::int as closed" +
      " from cases " + whereSql + " group by problem",
      params,
    ),
    query(
      "select to_char(opened at time zone 'UTC', 'YYYY-MM-DD') as day," +
      " count(*)::int as total," +
      " count(*) filter (where closed is null)::int as open" +
      " from cases " + dayWhere + " group by 1 order by 1",
      params,
    ),
    query(
      "select case when age <= 2 then '0-2' when age <= 7 then '3-7' when age <= 30 then '8-30' else '30+' end as band," +
      " count(*)::int as total from (select floor(extract(epoch from (" + asOfParam + "::timestamptz - opened)) / 86400.0) as age" +
      " from cases " + ageWhere + ") aged group by 1",
      [...params, asOf],
    ),
    query(
      "select" +
      " count(*) filter (where not exists (select 1 from work_items w where w.case_key = cases.key" +
      "   and coalesce(w.owner, '') <> ''))::int as no_owner," +
      " count(*) filter (where closed is null and opened is not null and" +
      "   opened + (case" +
      "     when problem ilike '%heat%' then 1" +
      "     when problem ilike '%drain%' or problem ilike '%sewer%' then 2" +
      "     when problem ilike '%water%' or problem ilike '%leak%' then 3" +
      "     when problem ilike '%garbage%' or problem ilike '%trash%' or problem ilike '%sanitation%' then 2" +
      "     when problem ilike '%pothole%' or problem ilike '%street condition%' or problem ilike '%road%' then 5" +
      "     when problem ilike '%dump%' or problem ilike '%debris%' then 5" +
      "     when problem ilike '%street light%' or problem ilike '%lighting%' then 7" +
      "     when problem ilike '%noise%' then 14" +
      "     else 30 end) * interval '1 day'" +
      "   < (select coalesce(max(opened), now()) from cases))::int as past_due" +
      " from cases " + openWhere,
      params,
    ),
    query(
      "select count(*)::int as closed_on_reference from cases " +
      (whereSql ? whereSql + " and" : "where") +
      " closed >= " + asOfParam + "::date and closed < (" + asOfParam + "::date + interval '1 day')",
      [...params, asOf],
    ),
  ]);

  const totalsRow = totalsResult.rows[0];
  const total = totalsRow.total;
  const medianHours = totalsRow.median_hours === null ? null : Number(totalsRow.median_hours);
  const medianAgeDays = totalsRow.median_age_days === null ? null : Number(totalsRow.median_age_days);
  const ageTotals = new Map(ageResult.rows.map(row => [row.band, row.total]));
  const byAge = ["0-2", "3-7", "8-30", "30+"].map(band => ({
    band,
    label: {"0-2": "0–2 days", "3-7": "3–7 days", "8-30": "8–30 days", "30+": "Over 30 days"}[band],
    total: ageTotals.get(band) || 0,
  }));
  const referenceDay = asOf ? new Date(asOf).toISOString().slice(0, 10) : null;

  const groupedByBorough = new Map();
  for (const row of groupedResult.rows) {
    const list = groupedByBorough.get(row.borough) || [];
    list.push(row);
    groupedByBorough.set(row.borough, list);
  }

  const byBorough = rankRows(boroughResult.rows.map(row => {
    const top = topProblem(groupedByBorough.get(row.borough) || []);
    return {
      borough: row.borough,
      total: row.total,
      open: row.open,
      closed: row.closed,
      share: total ? row.total / total : 0,
      topProblem: top ? top.problem : "",
      topProblemCount: top ? top.total : 0,
    };
  }), "borough");

  const byProblem = rankRows(problemResult.rows.map(row => ({
    problem: row.problem,
    total: row.total,
    open: row.open,
    closed: row.closed,
    share: total ? row.total / total : 0,
  })), "problem");

  res.json({
    source: "database",
    filter,
    asOf: asOf ? new Date(asOf).toISOString() : null,
    referenceDay,
    totals: {total, open: totalsRow.open, closed: totalsRow.closed, medianCloseHours: medianHours},
    insights: {
      open: totalsRow.open,
      closedOnReference: closedResult.rows[0].closed_on_reference,
      medianAgeDays,
      pastDue: deskResult.rows[0].past_due,
      noOwner: deskResult.rows[0].no_owner,
    },
    byBorough,
    byProblem,
    byAge,
    byDay: dayResult.rows,
  });
}));

api.get("/queue", wrap(async (req, res) => {
  const {whereSql, params} = buildWhere(req.query);
  const openWhere = (whereSql ? whereSql + " and" : "where") + " closed is null";
  const result = await query(
    "select cases.key, cases.problem, cases.agency, cases.borough, cases.opened, cases.closed, cases.status," +
    " w.owner, w.state, w.due," +
    " (w.due is not null and w.state <> 'closed' and" +
    "   w.due < (select coalesce(max(opened)::date, current_date) from cases)) as past_due" +
    " from cases left join lateral (select owner, state, due from work_items" +
    "   where work_items.case_key = cases.key order by id desc limit 1) w on true " +
    openWhere +
    " order by past_due desc, (w.owner is null or w.owner = '') desc, cases.opened asc, cases.key" +
    " limit 20",
    params,
  );
  res.json({
    total: result.rows.length,
    rows: result.rows.map(row => ({...row, state: row.state || "open", pastDue: Boolean(row.past_due)})),
  });
}));

api.get("/cases", wrap(async (req, res) => {
  const {whereSql, params} = buildWhere(req.query);
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 50));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const direction = req.query.sort === "opened_asc" ? "asc" : "desc";

  const totalResult = await query("select count(*)::int as n from cases " + whereSql, params);
  const rowsResult = await query(
    "select key, opened, closed, agency, problem, borough, status from cases " + whereSql +
    " order by opened " + direction + " nulls last, key" +
    " limit $" + (params.length + 1) + " offset $" + (params.length + 2),
    [...params, limit, offset],
  );
  res.json({total: totalResult.rows[0].n, rows: rowsResult.rows});
}));

api.get("/cases/:key", wrap(async (req, res) => {
  const key = req.params.key;
  const found = await query(
    "select key, opened, closed, agency, problem, borough, status, source from cases where key = $1",
    [key],
  );
  if (!found.rowCount) {
    return res.status(404).json({error: "That case is not in the database."});
  }
  const [works, proofs, history] = await Promise.all([
    query(
      "select id, case_key, owner, state, due, opened_by, closed_at from work_items" +
      " where case_key = $1 order by id",
      [key],
    ),
    query(
      "select p.id, p.work_item_id, p.note, p.\"by\" as by, p.at from proof p" +
      " join work_items w on w.id = p.work_item_id where w.case_key = $1 order by p.id",
      [key],
    ),
    query(
      "select id, case_key, work_item_id, action, old_state, new_state, note, \"by\" as by, at" +
      " from history where case_key = $1 order by at desc, id desc",
      [key],
    ),
  ]);
  const byWork = new Map(works.rows.map(row => [row.id, []]));
  for (const row of proofs.rows) {
    const list = byWork.get(row.work_item_id);
    if (list) list.push(row);
  }
  res.json({
    case: found.rows[0],
    workItems: works.rows.map(row => ({...row, proofs: byWork.get(row.id) || []})),
    history: history.rows,
  });
}));

api.post("/work-items", wrap(async (req, res) => {
  const body = req.body || {};
  const caseKey = text(body.case_key);
  const owner = text(body.owner);
  const openedBy = text(body.opened_by) || "Desk officer";
  const due = text(body.due);
  if (!caseKey) return res.status(400).json({error: "Choose a case first."});
  if (!owner) return res.status(400).json({error: "Add an owner for this work item."});
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    return res.status(400).json({error: "The due date must look like 2026-12-18."});
  }
  const exists = await query("select 1 from cases where key = $1", [caseKey]);
  if (!exists.rowCount) return res.status(404).json({error: "That case is not in the database."});

  const created = await withClient(async client => {
    const inserted = await client.query(
      "insert into work_items (case_key, owner, state, due, opened_by) values ($1,$2,'open',$3,$4) returning *",
      [caseKey, owner, due || null, openedBy],
    );
    const item = inserted.rows[0];
    await client.query(
      "insert into history (case_key, work_item_id, action, old_state, new_state, note, \"by\")" +
      " values ($1,$2,'work_item_opened',null,'open',$3,$4)",
      [caseKey, item.id, "Owner " + owner + (due ? ", due " + due : ""), openedBy],
    );
    return item;
  });
  res.status(201).json(created);
}));

api.patch("/work-items/:id", wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({error: "That work item id is not valid."});
  const body = req.body || {};

  const found = await query("select * from work_items where id = $1", [id]);
  if (!found.rowCount) return res.status(404).json({error: "That work item is not in the database."});
  const before = found.rows[0];

  const owner = body.owner === undefined ? before.owner : text(body.owner);
  const state = body.state === undefined ? before.state : text(body.state);
  const due = body.due === undefined ? before.due : (text(body.due) || null);

  if (!owner) return res.status(400).json({error: "A work item needs an owner."});
  if (!/^[a-z_]{2,24}$/.test(state)) return res.status(400).json({error: "Use a short state such as open or in_progress."});
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
    return res.status(400).json({error: "The due date must look like 2026-12-18."});
  }
  if (state === "closed" && before.state !== "closed") {
    const proofs = await query("select count(*)::int as n from proof where work_item_id = $1", [id]);
    if (!proofs.rows[0].n) {
      return res.status(400).json({error: "Add a proof note before you close this case."});
    }
  }

  const updated = await withClient(async client => {
    const result = await client.query(
      "update work_items set owner = $2, state = $3, due = $4 where id = $1 returning *",
      [id, owner, state, due],
    );
    await client.query(
      "insert into history (case_key, work_item_id, action, old_state, new_state, note, \"by\")" +
      " values ($1,$2,'work_item_updated',$3,$4,$5,$6)",
      [before.case_key, id, before.state, state, text(body.note) || null, text(body.by) || "Desk officer"],
    );
    return result.rows[0];
  });
  res.json(updated);
}));

api.post("/work-items/:id/proof", wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({error: "That work item id is not valid."});
  const body = req.body || {};
  const note = text(body.note);
  const by = text(body.by) || "Desk officer";
  if (!note) return res.status(400).json({error: "Write a short proof note first."});
  if (note.length > 2000) return res.status(400).json({error: "Keep the proof note under 2000 characters."});

  const found = await query("select * from work_items where id = $1", [id]);
  if (!found.rowCount) return res.status(404).json({error: "That work item is not in the database."});
  const item = found.rows[0];

  const created = await withClient(async client => {
    const inserted = await client.query(
      "insert into proof (work_item_id, note, \"by\") values ($1,$2,$3) returning *",
      [id, note, by],
    );
    await client.query(
      "insert into history (case_key, work_item_id, action, old_state, new_state, note, \"by\")" +
      " values ($1,$2,'proof_added',$3,$3,$4,$5)",
      [item.case_key, id, item.state, note, by],
    );
    return inserted.rows[0];
  });
  res.status(201).json(created);
}));

api.post("/work-items/:id/close", wrap(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({error: "That work item id is not valid."});
  const body = req.body || {};
  const by = text(body.by) || "Desk officer";

  const found = await query("select * from work_items where id = $1", [id]);
  if (!found.rowCount) return res.status(404).json({error: "That work item is not in the database."});
  const item = found.rows[0];
  if (item.state === "closed") {
    return res.status(400).json({error: "This work item is already closed."});
  }
  const proofs = await query("select count(*)::int as n from proof where work_item_id = $1", [id]);
  if (!proofs.rows[0].n) {
    return res.status(400).json({error: "Add a proof note before you close this case."});
  }

  const closed = await withClient(async client => {
    const result = await client.query(
      "update work_items set state = 'closed', closed_at = now() where id = $1 returning *",
      [id],
    );
    await client.query(
      "insert into history (case_key, work_item_id, action, old_state, new_state, note, \"by\")" +
      " values ($1,$2,'closed',$3,'closed',$4,$5)",
      [item.case_key, id, item.state, text(body.note) || "(with proof)", by],
    );
    return result.rows[0];
  });
  res.json(closed);
}));

api.post("/cases/:key/note", wrap(async (req, res) => {
  const key = text(req.params.key);
  const note = text((req.body || {}).note);
  const by = text((req.body || {}).by) || "Desk officer";
  if (!key) return res.status(400).json({error: "Choose a case first."});
  if (!note) return res.status(400).json({error: "Write a short note first."});
  if (note.length > 2000) return res.status(400).json({error: "Keep the note under 2000 characters."});
  const exists = await query("select 1 from cases where key = $1", [key]);
  if (!exists.rowCount) return res.status(404).json({error: "That case is not in the database."});
  const created = await withClient(async client => {
    const inserted = await client.query(
      "insert into history (case_key, action, note, \"by\") values ($1,'note_added',$2,$3) returning *",
      [key, note, by],
    );
    return inserted.rows[0];
  });
  res.status(201).json(created);
}));

api.get("/history", wrap(async (req, res) => {
  const key = text(req.query.case);
  if (!key) return res.status(400).json({error: "Add a case key to the history request."});
  const result = await query(
    "select id, case_key, work_item_id, action, old_state, new_state, note, \"by\" as by, at" +
    " from history where case_key = $1 order by at desc, id desc",
    [key],
  );
  res.json({case: key, history: result.rows});
}));

api.post("/ask", wrap(async (req, res) => {
  const question = text(req.body?.question);
  const rows = Array.isArray(req.body?.rows) ? req.body.rows.slice(0, 300) : [];
  if (!question) return res.status(400).json({error: "No question was sent.", fallback: true});

  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({error: "The model is not available.", fallback: true});
  }

  const prompt =
    "You are a city operations assistant. Answer the question using only the rows in the JSON below. " +
    "Do not invent a number or a fact that is not in the rows. " +
    "Reply with one short paragraph, then a final line exactly 'Rows used: N' where N is the number of rows in the JSON. " +
    "Question: " + question + "\\nRows: " + JSON.stringify(rows);

  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent";
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {"Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY},
      body: JSON.stringify({
        contents: [{parts: [{text: prompt}]}],
        generationConfig: {temperature: 0},
      }),
    });
  } catch {
    return res.status(502).json({error: "The model is not available.", fallback: true});
  }
  if (!response.ok) return res.status(502).json({error: "The model is not available.", fallback: true});
  let data;
  try { data = await response.json(); } catch {
    return res.status(502).json({error: "The model is not available.", fallback: true});
  }
  const answer = data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  if (!answer) return res.status(502).json({error: "The model is not available.", fallback: true});
  res.json({ok: true, answer, rowsUsed: rows.length});
}));
