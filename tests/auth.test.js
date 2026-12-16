import test, {after, before} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

let EmbeddedPostgres = null;
try {
  EmbeddedPostgres = (await import("embedded-postgres")).default;
} catch {
  EmbeddedPostgres = null;
}
const skip = EmbeddedPostgres ? false : "embedded-postgres is not installed. Run npm install.";

let pgServer;
let httpServer;
let base = "";

async function request(pathname, options = {}) {
  const response = await fetch(base + pathname, options);
  return {status: response.status, body: await response.json().catch(() => null), response};
}

before(async () => {
  if (!EmbeddedPostgres) return;
  const port = 57500 + Math.floor(Math.random() * 300);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "hotspot311-auth-"));
  pgServer = new EmbeddedPostgres({databaseDir: directory, user: "postgres", password: "postgres", port, persistent: false});
  await pgServer.initialise();
  await pgServer.start();
  await pgServer.createDatabase("hotspot");
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/hotspot`;
  const {createApp} = await import("../server/index.js");
  const app = createApp();
  await new Promise(resolve => { httpServer = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  if (httpServer) await new Promise(resolve => httpServer.close(resolve));
  const {closePool} = await import("../server/db.js");
  await closePool();
  if (pgServer) await pgServer.stop();
});

test("V2 citizen auth uses a server session, CSRF, and no public officer registration", {skip}, async () => {
  const badPassword = await request("/api/v2/auth/citizens/register", {
    method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email: "citizen@example.test", password: "short"}),
  });
  assert.equal(badPassword.status, 400);

  const register = await request("/api/v2/auth/citizens/register", {
    method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email: "citizen@example.test", password: "A long unique passphrase"}),
  });
  assert.equal(register.status, 201);
  assert.equal(register.body.user.role, "CITIZEN");
  assert.equal(register.body.user.emailVerified, false);

  const login = await request("/api/v2/auth/login", {
    method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({email: "citizen@example.test", password: "A long unique passphrase", portal: "citizen"}),
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, "CITIZEN");
  assert.ok(login.body.csrfToken);
  const cookie = login.response.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);

  const me = await request("/api/v2/auth/me", {headers: {cookie}});
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, "citizen@example.test");

  const unverifiedLogout = await request("/api/v2/auth/logout", {method: "POST", headers: {cookie}});
  assert.equal(unverifiedLogout.status, 403);

  const logout = await request("/api/v2/auth/logout", {method: "POST", headers: {cookie, "x-csrf-token": login.body.csrfToken}});
  assert.equal(logout.status, 200);
  const afterLogout = await request("/api/v2/auth/me", {headers: {cookie}});
  assert.equal(afterLogout.status, 401);

  const publicOfficerRoute = await request("/api/v2/auth/officers/register", {method: "POST"});
  assert.equal(publicOfficerRoute.status, 404);
  const adminRoute = await request("/api/v2/admin/departments");
  assert.equal(adminRoute.status, 401);
});
