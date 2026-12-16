import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import express from "express";
import {query, withClient} from "./db.js";
import {requireCsrf, requireRole} from "./auth.js";

export const adminRouter = express.Router();
const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const text = value => (typeof value === "string" ? value.trim() : "");
const emailFor = value => text(value).toLowerCase();
const passwordValid = value => typeof value === "string" && value.length >= 12 && value.length <= 128;

adminRouter.use(requireRole("ADMIN"));
adminRouter.use((req, res, next) => {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS") return next();
  return requireCsrf(req, res, next);
});

adminRouter.get("/departments", wrap(async (req, res) => {
  const result = await query("select id, code, name, active from departments where active = true order by name");
  res.json({departments: result.rows});
}));

adminRouter.post("/departments", wrap(async (req, res) => {
  const code = text(req.body?.code).toUpperCase();
  const name = text(req.body?.name);
  if (!/^[A-Z0-9_-]{2,32}$/.test(code) || !name || name.length > 120) {
    return res.status(400).json({error: "Enter a department code and name.", code: "INVALID_DEPARTMENT"});
  }
  try {
    const result = await query("insert into departments (id, code, name) values ($1,$2,$3) returning id, code, name, active", [crypto.randomUUID(), code, name]);
    res.status(201).json({department: result.rows[0]});
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({error: "That department already exists.", code: "DEPARTMENT_EXISTS"});
    throw error;
  }
}));

adminRouter.get("/jurisdictions", wrap(async (req, res) => {
  const result = await query("select id, name, kind, active from jurisdictions where active = true order by kind, name");
  res.json({jurisdictions: result.rows});
}));

adminRouter.post("/jurisdictions", wrap(async (req, res) => {
  const name = text(req.body?.name);
  const kind = text(req.body?.kind).toLowerCase();
  if (!name || name.length > 120 || !/^[a-z_]{2,32}$/.test(kind)) {
    return res.status(400).json({error: "Enter a jurisdiction name and type.", code: "INVALID_JURISDICTION"});
  }
  try {
    const result = await query("insert into jurisdictions (id, name, kind) values ($1,$2,$3) returning id, name, kind, active", [crypto.randomUUID(), name, kind]);
    res.status(201).json({jurisdiction: result.rows[0]});
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({error: "That jurisdiction already exists.", code: "JURISDICTION_EXISTS"});
    throw error;
  }
}));

adminRouter.post("/officers", wrap(async (req, res) => {
  const email = emailFor(req.body?.email);
  const password = req.body?.password;
  const departmentId = text(req.body?.departmentId);
  const jurisdictionIds = Array.isArray(req.body?.jurisdictionIds) ? [...new Set(req.body.jurisdictionIds.map(text).filter(Boolean))] : [];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !passwordValid(password) || !departmentId || !jurisdictionIds.length) {
    return res.status(400).json({error: "Provide an officer email, strong password, department, and jurisdiction.", code: "INVALID_OFFICER"});
  }
  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const officer = await withClient(async client => {
      const department = await client.query("select id from departments where id = $1 and active = true", [departmentId]);
      if (!department.rowCount) return null;
      const scopes = await client.query("select id from jurisdictions where id = any($1::uuid[]) and active = true", [jurisdictionIds]);
      if (scopes.rowCount !== jurisdictionIds.length) return null;
      const user = await client.query("insert into users (id, email, password_hash, role, email_verified_at) values ($1,$2,$3,'OFFICER',now()) returning id, email, role", [crypto.randomUUID(), email, passwordHash]);
      await client.query("insert into officer_profiles (user_id, department_id) values ($1,$2)", [user.rows[0].id, departmentId]);
      for (const jurisdictionId of jurisdictionIds) {
        await client.query("insert into officer_jurisdictions (officer_id, jurisdiction_id) values ($1,$2)", [user.rows[0].id, jurisdictionId]);
      }
      return user.rows[0];
    });
    if (!officer) return res.status(400).json({error: "Choose active department and jurisdictions.", code: "INVALID_SCOPE"});
    res.status(201).json({officer});
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({error: "An account already exists for this email.", code: "EMAIL_EXISTS"});
    throw error;
  }
}));
