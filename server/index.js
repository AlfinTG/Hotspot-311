// One Node service. It serves the page and it is the only thing that writes records.
import "./env.js";
import path from "node:path";
import crypto from "node:crypto";
import {fileURLToPath} from "node:url";
import express from "express";
import {api} from "./api.js";
import {authRouter, loadSession} from "./auth.js";
import {adminRouter} from "./admin.js";
import {citizenRouter} from "./citizen.js";
import {governmentRouter, processEscalations} from "./government.js";
import {unifiedGovernmentRouter} from "./unified-government.js";
import {NoDatabaseError, databaseConfigured} from "./db.js";
import {startAutoSync} from "./sync.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// The page loads MapLibre from unpkg, map tiles from the map host, and reads the open
// city feed. Nothing else may load or be called.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' https://unpkg.com",
  "style-src 'self' 'unsafe-inline' https://unpkg.com",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://data.cityofnewyork.us https://*.maplibre.org https://demotiles.maplibre.org https://*.openstreetmap.org https://*.openstreetmap.fr",
  "worker-src 'self' blob:",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

export function securityHeaders(req, res, next) {
  res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(), camera=(self)");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("X-DNS-Prefetch-Control", "off");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  res.removeHeader("X-Powered-By");
  next();
}

// A write is 30 a minute per address. Reads are never limited.
const WRITE_LIMIT = 30;
const WRITE_WINDOW_MS = 60_000;

export function createWriteLimiter({limit = WRITE_LIMIT, windowMs = WRITE_WINDOW_MS} = {}) {
  const seen = new Map();
  return function writeLimiter(req, res, next) {
    if (req.method !== "POST" && req.method !== "PUT" && req.method !== "PATCH" && req.method !== "DELETE") {
      return next();
    }
    const address = req.ip || req.socket?.remoteAddress || "unknown";
    const now = Date.now();
    const list = (seen.get(address) || []).filter(at => now - at < windowMs);
    if (list.length >= limit) {
      const wait = Math.ceil((windowMs - (now - list[0])) / 1000);
      res.setHeader("Retry-After", String(Math.max(1, wait)));
      return res.status(429).json({error: "Too many writes. Wait a minute and try again."});
    }
    list.push(now);
    seen.set(address, list);
    if (seen.size > 5000) seen.clear();
    return next();
  };
}

export function createApp({writeLimit = WRITE_LIMIT, writeWindowMs = WRITE_WINDOW_MS} = {}) {
  const app = express();
  if (process.env.TRUST_PROXY === "true") app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use((req, res, next) => {
    req.requestId = crypto.randomUUID();
    res.setHeader("X-Request-ID", req.requestId);
    next();
  });
  app.use(securityHeaders);
  // Base64-encoded 5 MB evidence needs more than 5 MB on the wire.
  app.use(express.json({limit: "7mb"}));
  app.use(createWriteLimiter({limit: writeLimit, windowMs: writeWindowMs}));

  app.use("/api/v2", loadSession);
  app.use("/api/v2/auth", authRouter);
  app.use("/api/v2/admin", adminRouter);
  app.use("/api/v2/citizen", citizenRouter);
  app.use("/api/v2/government", governmentRouter);
  app.use("/api/v2/unified-government", unifiedGovernmentRouter);
  app.use("/api", api);

  app.use(express.static(root, {
    index: "index.html",
    setHeaders(response, filePath) {
      // A deploy must reach the browser. Code, CSS and CSV are always checked.
      if (/\.(csv|js|css|html)$/.test(filePath)) {
        response.setHeader("Cache-Control", "no-cache");
      }
    },
  }));

  app.use("/api", (req, res) => {
    res.status(404).json({error: "No such endpoint."});
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    // A database that is down must read the same as a database that is missing.
    const offlineCode = String(error.code || "");
    const databaseDown = /^(ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ERR_INVALID_URL|28P01|3D000|57P03|080)/
      .test(offlineCode);
    if (error instanceof NoDatabaseError || error.status === 503 || databaseDown) {
      return res.status(503).json({error: "The database is not connected."});
    }
    if (error.status && error.status < 500) {
      return res.status(error.status).json({error: error.message});
    }
    console.error("Unhandled request error", {requestId: req.requestId, name: error?.name, code: error?.code});
    res.status(500).json({error: "The server could not finish that request."});
  });

  return app;
}

const runDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (runDirectly) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp();
  app.listen(port, "0.0.0.0", () => {
    console.log("Hotspot 311 on http://localhost:" + port);
    console.log(databaseConfigured()
      ? "Database: DATABASE_URL is set. Run npm run seed once if the tables are empty."
      : "Database: DATABASE_URL is not set. The page will read data/requests.csv.");
    startAutoSync(120_000);
    const runEscalations = () => processEscalations().catch(error => console.error("Escalation processor error", error.message));
    runEscalations();
    setInterval(runEscalations, 60_000).unref();
  });
}
