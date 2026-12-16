// Create the initial administrator from deployment secrets. This is deliberately
// a CLI command, not an HTTP endpoint and not a frontend demo credential.
import "./env.js";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import {query, closePool} from "./db.js";

const email = String(process.env.BOOTSTRAP_ADMIN_EMAIL || "").trim().toLowerCase();
const password = String(process.env.BOOTSTRAP_ADMIN_PASSWORD || "");

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 12 || password.length > 128) {
  console.error("Set BOOTSTRAP_ADMIN_EMAIL and a 12-128 character BOOTSTRAP_ADMIN_PASSWORD.");
  process.exitCode = 1;
} else {
  try {
    const existing = await query("select id from users where role = 'ADMIN' limit 1");
    if (existing.rowCount) {
      console.error("An administrator already exists; bootstrap is disabled.");
      process.exitCode = 1;
    } else {
      const passwordHash = await bcrypt.hash(password, 12);
      await query(
        "insert into users (id, email, password_hash, role, email_verified_at) values ($1,$2,$3,'ADMIN',now())",
        [crypto.randomUUID(), email, passwordHash],
      );
      console.log("Initial administrator created.");
    }
  } catch (error) {
    console.error("Could not create the initial administrator.");
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
