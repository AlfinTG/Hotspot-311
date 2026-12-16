import crypto from "node:crypto";
import {query} from "./db.js";

const hash = value => crypto.createHash("sha256").update(String(value || "")).digest("hex");

/** Store minimal security-relevant events. Never pass secrets, tokens, or bodies here. */
export async function audit(req, {actorId = null, action, targetType, targetId = null, outcome = "success", metadata = {}}) {
  const safeMetadata = metadata && typeof metadata === "object" ? metadata : {};
  await query(
    "insert into audit_logs (id, actor_id, action, target_type, target_id, outcome, request_id, ip_hash, metadata)" +
    " values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)",
    [crypto.randomUUID(), actorId, action, targetType, targetId, outcome, req.requestId || null,
      hash(req.ip || req.socket?.remoteAddress || "unknown"), JSON.stringify(safeMetadata)],
  );
}
