import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import express from "express";
import {query, withClient} from "./db.js";
import {audit} from "./audit.js";

export const authRouter = express.Router();
authRouter.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});

const COOKIE_NAME = "hotspot_session";
const SESSION_TTL_MS = Number(process.env.AUTH_SESSION_TTL_HOURS || 168) * 60 * 60 * 1000;
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const BCRYPT_ROUNDS = 12;
const LOGIN_LIMIT = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const loginAttempts = new Map();

const wrap = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const safeText = value => (typeof value === "string" ? value.trim() : "");
const tokenHash = value => crypto.createHash("sha256").update(value).digest("hex");
const newToken = () => crypto.randomBytes(32).toString("base64url");
const emailFor = value => safeText(value).toLowerCase();

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map(part => {
    const at = part.indexOf("=");
    if (at < 0) return ["", ""];
    return [part.slice(0, at).trim(), decodeURIComponent(part.slice(at + 1).trim())];
  }).filter(([key]) => key));
}

function secureCookie(req) {
  // A Secure cookie cannot round-trip over plain localhost HTTP. In production
  // we still require HTTPS, including when TLS is terminated by a trusted proxy.
  return process.env.NODE_ENV === "production" && (req.secure || req.get("x-forwarded-proto") === "https");
}

function setSessionCookie(req, res, rawToken) {
  const parts = [
    `${COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (secureCookie(req)) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

function clearSessionCookie(req, res) {
  const parts = [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secureCookie(req)) parts.push("Secure");
  res.append("Set-Cookie", parts.join("; "));
}

function clientAddress(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function loginAllowed(req, email) {
  const now = Date.now();
  const key = `${clientAddress(req)}:${email}`;
  const hits = (loginAttempts.get(key) || []).filter(at => now - at < LOGIN_WINDOW_MS);
  if (hits.length >= LOGIN_LIMIT) return false;
  hits.push(now);
  loginAttempts.set(key, hits);
  if (loginAttempts.size > 10_000) loginAttempts.clear();
  return true;
}

function resetLoginAttempts(req, email) {
  loginAttempts.delete(`${clientAddress(req)}:${email}`);
}

function validatePassword(password) {
  if (password.length < 12 || password.length > 128) {
    return "Use a password between 12 and 128 characters.";
  }
  return "";
}

function publicUser(user) {
  return {id: user.id, email: user.email, role: user.role, emailVerified: Boolean(user.email_verified_at), demoWorkspace: Boolean(user.workspace_id)};
}

async function createSession(userId, req) {
  const rawToken = newToken();
  const csrfToken = newToken();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await query(
    "insert into sessions (id, user_id, token_hash, csrf_token_hash, expires_at, ip_hash, user_agent_hash)" +
    " values ($1,$2,$3,$4,$5,$6,$7)",
    [crypto.randomUUID(), userId, tokenHash(rawToken), tokenHash(csrfToken), expiresAt,
      tokenHash(clientAddress(req)), tokenHash(String(req.get("user-agent") || ""))],
  );
  return {rawToken, csrfToken, expiresAt};
}

async function sendEmail({to, subject, text}) {
  const endpoint = process.env.EMAIL_DELIVERY_URL;
  if (!endpoint) return false;
  const headers = {"content-type": "application/json"};
  if (process.env.EMAIL_DELIVERY_TOKEN) headers.authorization = `Bearer ${process.env.EMAIL_DELIVERY_TOKEN}`;
  const response = await fetch(endpoint, {method: "POST", headers, body: JSON.stringify({to, subject, text})});
  return response.ok;
}

async function issueVerification(user) {
  const rawToken = newToken();
  const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
  await query("delete from email_verification_tokens where user_id = $1", [user.id]);
  await query(
    "insert into email_verification_tokens (id, user_id, token_hash, expires_at) values ($1,$2,$3,$4)",
    [crypto.randomUUID(), user.id, tokenHash(rawToken), expiresAt],
  );
  const sent = await sendEmail({
    to: user.email,
    subject: "Verify your Hotspot 311 account",
    text: `Use this verification token before ${expiresAt.toISOString()}: ${rawToken}`,
  });
  return sent;
}

export async function loadSession(req, res, next) {
  try {
    const rawToken = parseCookies(req.headers.cookie)[COOKIE_NAME];
    if (!rawToken) return next();
    const found = await query(
      "select s.id as session_id, s.csrf_token_hash, s.expires_at, u.id, u.email, u.role, u.email_verified_at, u.workspace_id" +
      " from sessions s join users u on u.id = s.user_id" +
      " where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and u.active = true",
      [tokenHash(rawToken)],
    );
    if (found.rowCount) {
      const session = found.rows[0];
      req.auth = {sessionId: session.session_id, rawToken, user: session, csrfTokenHash: session.csrf_token_hash};
      // Keep an actively used session alive without forcing a new sign-in. The
      // expiry remains server-authoritative and logout/revocation still wins.
      if (new Date(session.expires_at).getTime() - Date.now() < SESSION_TTL_MS / 2) {
        const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
        await query("update sessions set expires_at = $2 where id = $1 and revoked_at is null", [session.session_id, expiresAt]);
        setSessionCookie(req, res, rawToken);
      }
    }
    return next();
  } catch (error) {
    return next(error);
  }
}

export function requireAuth(req, res, next) {
  if (!req.auth) return res.status(401).json({error: "Sign in is required.", code: "AUTH_REQUIRED"});
  return next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.auth) return res.status(401).json({error: "Sign in is required.", code: "AUTH_REQUIRED"});
    if (!roles.includes(req.auth.user.role)) return res.status(403).json({error: "You do not have access to this resource.", code: "FORBIDDEN"});
    return next();
  };
}

/**
 * Scope middleware for government complaint routes. The resolver must obtain
 * the target department and jurisdiction from trusted server-side records,
 * never from a client-supplied role or scope field.
 */
export function requireOfficerScope(resolveScope) {
  return async (req, res, next) => {
    try {
      if (!req.auth) return res.status(401).json({error: "Sign in is required.", code: "AUTH_REQUIRED"});
      const scope = await resolveScope(req);
      if (!scope || (scope.workspaceId || null) !== (req.auth.user.workspace_id || null)) return res.status(403).json({error: "You do not have access to this resource.", code: "FORBIDDEN"});
      if (req.auth.user.role === "ADMIN") return next();
      if (!scope.departmentId || !scope.jurisdictionId) return res.status(403).json({error: "You do not have access to this resource.", code: "FORBIDDEN"});
      if (req.auth.user.role !== "OFFICER") return res.status(403).json({error: "You do not have access to this resource.", code: "FORBIDDEN"});
      const allowed = await query(
        "select 1 from officer_profiles p join officer_jurisdictions j on j.officer_id = p.user_id" +
        " where p.user_id = $1 and p.department_id = $2 and p.active = true and j.jurisdiction_id = $3",
        [req.auth.user.id, scope.departmentId, scope.jurisdictionId],
      );
      if (!allowed.rowCount) return res.status(403).json({error: "You do not have access to this resource.", code: "FORBIDDEN"});
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function requireCsrf(req, res, next) {
  const supplied = safeText(req.get("x-csrf-token"));
  if (!req.auth || !supplied || !crypto.timingSafeEqual(Buffer.from(tokenHash(supplied)), Buffer.from(req.auth.csrfTokenHash))) {
    return res.status(403).json({error: "The request could not be verified.", code: "CSRF_INVALID"});
  }
  return next();
}

authRouter.post("/citizens/register", wrap(async (req, res) => {
  const email = emailFor(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    return res.status(400).json({error: "Enter a valid email address.", code: "INVALID_EMAIL"});
  }
  const passwordError = validatePassword(password);
  if (passwordError) return res.status(400).json({error: passwordError, code: "INVALID_PASSWORD"});
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  let user;
  try {
    const result = await query(
      "insert into users (id, email, password_hash, role) values ($1,$2,$3,'CITIZEN')" +
      " returning id, email, role, email_verified_at",
      [crypto.randomUUID(), email, passwordHash],
    );
    user = result.rows[0];
  } catch (error) {
    if (error.code === "23505") return res.status(409).json({error: "An account already exists for this email.", code: "EMAIL_EXISTS"});
    throw error;
  }
  const delivered = await issueVerification(user);
  await audit(req, {actorId: user.id, action: "citizen_registered", targetType: "user", targetId: user.id,
    metadata: {verificationEmailSent: delivered}});
  res.status(201).json({ok: true, user: publicUser(user), verificationEmailSent: delivered});
}));

authRouter.post("/login", wrap(async (req, res) => {
  const email = emailFor(req.body?.email);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const portal = safeText(req.body?.portal).toLowerCase();
  if (!loginAllowed(req, email)) {
    await audit(req, {action: "login_rate_limited", targetType: "auth", outcome: "denied"});
    return res.status(429).json({error: "Too many sign-in attempts. Try again later.", code: "LOGIN_RATE_LIMITED"});
  }
  const result = await query("select id, email, password_hash, role, email_verified_at from users where email = $1 and active = true", [email]);
  const user = result.rows[0];
  const valid = user && await bcrypt.compare(password, user.password_hash);
  if (!valid) {
    await audit(req, {action: "login_failed", targetType: "auth", outcome: "failure"});
    return res.status(401).json({error: "Email or password is incorrect.", code: "INVALID_CREDENTIALS"});
  }
  if (portal === "citizen" && user.role !== "CITIZEN") return res.status(403).json({error: "Use the government portal for this account.", code: "WRONG_PORTAL"});
  if (portal === "government" && user.role === "CITIZEN") return res.status(403).json({error: "Use the citizen portal for this account.", code: "WRONG_PORTAL"});
  const session = await createSession(user.id, req);
  resetLoginAttempts(req, email);
  setSessionCookie(req, res, session.rawToken);
  await audit(req, {actorId: user.id, action: "login_succeeded", targetType: "session"});
  res.json({ok: true, user: publicUser(user), csrfToken: session.csrfToken, expiresAt: session.expiresAt.toISOString()});
}));

authRouter.get("/csrf", requireAuth, wrap(async (req, res) => {
  const csrfToken = newToken();
  await query("update sessions set csrf_token_hash = $2 where id = $1 and revoked_at is null", [req.auth.sessionId, tokenHash(csrfToken)]);
  res.json({csrfToken});
}));

authRouter.get("/me", requireAuth, (req, res) => res.json({user: publicUser(req.auth.user)}));

authRouter.post("/logout", requireAuth, requireCsrf, wrap(async (req, res) => {
  await query("update sessions set revoked_at = now() where id = $1 and revoked_at is null", [req.auth.sessionId]);
  await audit(req, {actorId: req.auth.user.id, action: "logout", targetType: "session", targetId: req.auth.sessionId});
  clearSessionCookie(req, res);
  res.json({ok: true});
}));

authRouter.post("/email-verifications", requireAuth, requireCsrf, wrap(async (req, res) => {
  if (req.auth.user.email_verified_at) return res.json({ok: true, alreadyVerified: true});
  const delivered = await issueVerification(req.auth.user);
  res.status(delivered ? 202 : 503).json(delivered
    ? {ok: true}
    : {error: "Verification email delivery is not configured.", code: "EMAIL_UNAVAILABLE"});
}));

authRouter.post("/email-verifications/confirm", wrap(async (req, res) => {
  const token = safeText(req.body?.token);
  if (!token) return res.status(400).json({error: "Enter the verification token.", code: "TOKEN_REQUIRED"});
  const verified = await withClient(async client => {
    const found = await client.query(
      "select id, user_id from email_verification_tokens where token_hash = $1 and consumed_at is null and expires_at > now() for update",
      [tokenHash(token)],
    );
    if (!found.rowCount) return false;
    await client.query("update users set email_verified_at = coalesce(email_verified_at, now()), updated_at = now() where id = $1", [found.rows[0].user_id]);
    await client.query("update email_verification_tokens set consumed_at = now() where id = $1", [found.rows[0].id]);
    return true;
  });
  if (!verified) return res.status(400).json({error: "That verification token is invalid or expired.", code: "TOKEN_INVALID"});
  res.json({ok: true});
}));

authRouter.post("/password-resets", wrap(async (req, res) => {
  const email = emailFor(req.body?.email);
  const result = await query("select id, email from users where email = $1 and active = true", [email]);
  if (result.rowCount) {
    const user = result.rows[0];
    const rawToken = newToken();
    const expiresAt = new Date(Date.now() + TOKEN_TTL_MS);
    await query("delete from password_reset_tokens where user_id = $1", [user.id]);
    await query("insert into password_reset_tokens (id, user_id, token_hash, expires_at) values ($1,$2,$3,$4)", [crypto.randomUUID(), user.id, tokenHash(rawToken), expiresAt]);
    await sendEmail({to: user.email, subject: "Reset your Hotspot 311 password", text: `Use this reset token before ${expiresAt.toISOString()}: ${rawToken}`});
  }
  res.status(202).json({ok: true});
}));

authRouter.post("/password-resets/confirm", wrap(async (req, res) => {
  const token = safeText(req.body?.token);
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const passwordError = validatePassword(password);
  if (passwordError) return res.status(400).json({error: passwordError, code: "INVALID_PASSWORD"});
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const changed = await withClient(async client => {
    const found = await client.query("select id, user_id from password_reset_tokens where token_hash = $1 and consumed_at is null and expires_at > now() for update", [tokenHash(token)]);
    if (!found.rowCount) return false;
    await client.query("update users set password_hash = $2, updated_at = now() where id = $1", [found.rows[0].user_id, passwordHash]);
    await client.query("update password_reset_tokens set consumed_at = now() where id = $1", [found.rows[0].id]);
    await client.query("update sessions set revoked_at = now() where user_id = $1 and revoked_at is null", [found.rows[0].user_id]);
    return true;
  });
  if (!changed) return res.status(400).json({error: "That reset token is invalid or expired.", code: "TOKEN_INVALID"});
  res.json({ok: true});
}));
