import test, {after, before} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";

let EmbeddedPostgres = null;
try {
  EmbeddedPostgres = (await import("embedded-postgres")).default;
} catch {
  EmbeddedPostgres = null;
}
const skip = EmbeddedPostgres ? false : "embedded-postgres is not installed.";
const PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2foAAAAASUVORK5CYII=";
const password = "A long unique passphrase";

let pgServer;
let httpServer;
let base = "";

async function request(pathname, options = {}) {
  const response = await fetch(base + pathname, options);
  return {status: response.status, body: await response.json().catch(() => null), response};
}

before(async () => {
  if (!EmbeddedPostgres) return;
  const port = 57400 + Math.floor(Math.random() * 200);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "hotspot311-core-"));
  pgServer = new EmbeddedPostgres({databaseDir: directory, user: "postgres", password: "postgres", port, persistent: false});
  await pgServer.initialise();
  await pgServer.start();
  await pgServer.createDatabase("hotspot");
  process.env.DATABASE_URL = `postgres://postgres:postgres@127.0.0.1:${port}/hotspot`;
  const {createApp} = await import("../server/index.js");
  const app = createApp({writeLimit: 200});
  await new Promise(resolve => { httpServer = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${httpServer.address().port}`;
});

after(async () => {
  if (httpServer) {
    httpServer.closeAllConnections?.();
    await new Promise(resolve => httpServer.close(resolve));
  }
  const {closePool} = await import("../server/db.js");
  await closePool();
  if (pgServer) await pgServer.stop();
});

test("Landing page HTML & CSS match the hero design and expose portal controls", async () => {
  const html = await fs.readFile(new URL("../index.html", import.meta.url), "utf8");
  const css = await fs.readFile(new URL("../style.css", import.meta.url), "utf8");
  assert.match(html, /Better cities\./);
  assert.match(html, /Better <span class="landing-accent">decisions<\/span>\./);
  assert.match(html, /Transforming citizen complaints into meaningful action\./);
  assert.match(html, /Explore demo/);
  assert.match(html, /Report an issue/);
  assert.match(html, /id="landing-login-btn"/);
  assert.match(css, /\.landing-glass\s*\{/);
  assert.match(css, /assets\/city-hero\.jpg/);
});

test("End-to-end V2 workflow: registration, assignment to contractor, progress, proof verification, closure, workforce, reports, and citizen tracking", {skip}, async () => {
  const {query} = await import("../server/db.js");
  const hash = await bcrypt.hash(password, 10);

  // Create admin, officer, department, jurisdiction
  const adminId = crypto.randomUUID();
  const officerId = crypto.randomUUID();
  const deptId = crypto.randomUUID();
  const jurId = crypto.randomUUID();
  await query("insert into departments (id, code, name) values ($1,'ROADS','Roads & Infrastructure')", [deptId]);
  await query("insert into jurisdictions (id, name, kind) values ($1,'Ward 4','ward')", [jurId]);
  await query("insert into users (id, email, password_hash, role, email_verified_at) values ($1,'admin@city.gov',$2,'ADMIN',now())", [adminId, hash]);
  await query("insert into users (id, email, password_hash, role, email_verified_at) values ($1,'worker@city.gov',$2,'OFFICER',now())", [officerId, hash]);
  await query("insert into officer_profiles (user_id, department_id) values ($1,$2)", [officerId, deptId]);
  await query("insert into officer_jurisdictions (officer_id, jurisdiction_id) values ($1,$2)", [officerId, jurId]);

  // 1. Citizen registration & login + Complaint registration with photo + location
  await request("/api/v2/auth/citizens/register", {
    method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({email: "resident@example.test", password}),
  });
  const citLogin = await request("/api/v2/auth/login", {
    method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({email: "resident@example.test", password, portal: "citizen"}),
  });
  const citCookie = citLogin.response.headers.get("set-cookie");
  const citCsrf = citLogin.body.csrfToken;

  const submitted = await request("/api/v2/citizen/complaints", {
    method: "POST",
    headers: {"content-type": "application/json", cookie: citCookie, "x-csrf-token": citCsrf, "idempotency-key": "core-e2e-1"},
    body: JSON.stringify({
      category: "Roads & lighting",
      area: "Ward 4",
      description: "Deep pothole near school crosswalk.",
      latitude: 40.7306,
      longitude: -73.9866,
      photo: PNG_DATA_URL,
    }),
  });
  assert.equal(submitted.status, 201);
  const ref = submitted.body.complaint.reference;

  // Admin & Officer login
  const adminLogin = await request("/api/v2/auth/login", {
    method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({email: "admin@city.gov", password, portal: "government"}),
  });
  const adminCookie = adminLogin.response.headers.get("set-cookie");
  const adminCsrf = adminLogin.body.csrfToken;

  const officerLogin = await request("/api/v2/auth/login", {
    method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({email: "worker@city.gov", password, portal: "government"}),
  });
  const officerCookie = officerLogin.response.headers.get("set-cookie");
  const officerCsrf = officerLogin.body.csrfToken;

  // 2. Work assignment to department + supervising worker + contractor
  const assign = await request(`/api/v2/government/complaints/${ref}/assignments`, {
    method: "POST",
    headers: {"content-type": "application/json", cookie: adminCookie, "x-csrf-token": adminCsrf},
    body: JSON.stringify({
      departmentId: deptId,
      jurisdictionId: jurId,
      officerId,
      assigneeType: "contractor",
      contractorName: "Apex Roadworks Crew",
      dueAt: new Date(Date.now() + 48 * 3600000).toISOString(),
    }),
  });
  assert.equal(assign.status, 201);
  assert.equal(assign.body.assignment.contractorName, "Apex Roadworks Crew");

  // 3. Progress tracking (ongoing work & days since submission)
  const prog = await request(`/api/v2/government/complaints/${ref}/progress`, {
    method: "POST",
    headers: {"content-type": "application/json", cookie: officerCookie, "x-csrf-token": officerCsrf},
    body: JSON.stringify({progressPercent: 60, note: "Asphalt crew arrived and excavated site."}),
  });
  assert.equal(prog.status, 200);
  assert.equal(prog.body.progress.progressPercent, 60);

  const officerDetail = await request(`/api/v2/government/complaints/${ref}`, {headers: {cookie: officerCookie}});
  assert.equal(officerDetail.status, 200);
  assert.equal(officerDetail.body.complaint.progress_percent, 60);
  assert.equal(officerDetail.body.complaint.days_since_submission, 0);
  assert.equal(officerDetail.body.assignment.contractor_name, "Apex Roadworks Crew");

  // 4. Resolution verification: worker uploads completion proof & submits, officer/admin verifies & closes
  const proof = await request(`/api/v2/government/complaints/${ref}/evidence`, {
    method: "POST",
    headers: {"content-type": "application/json", cookie: officerCookie, "x-csrf-token": officerCsrf},
    body: JSON.stringify({photo: PNG_DATA_URL, shareWithCitizen: true}),
  });
  assert.equal(proof.status, 201);

  const submitVerify = await request(`/api/v2/government/complaints/${ref}/status`, {
    method: "POST",
    headers: {"content-type": "application/json", cookie: officerCookie, "x-csrf-token": officerCsrf},
    body: JSON.stringify({status: "RESOLUTION_SUBMITTED", publicMessage: "Pothole repaired and compacted.", version: officerDetail.body.complaint.version}),
  });
  assert.equal(submitVerify.status, 200);

  const verifiedClose = await request(`/api/v2/government/complaints/${ref}/verify-close`, {
    method: "POST",
    headers: {"content-type": "application/json", cookie: adminCookie, "x-csrf-token": adminCsrf},
    body: JSON.stringify({resolutionNote: "Inspector verified repaired surface and clean markings.", version: submitVerify.body.complaint.version}),
  });
  assert.equal(verifiedClose.status, 200);
  assert.equal(verifiedClose.body.complaint.status, "CLOSED");

  // 5. Workforce monitoring (worker + contractor counts)
  const workload = await request("/api/v2/government/workload", {headers: {cookie: adminCookie}});
  assert.equal(workload.status, 200);
  const workerRow = workload.body.workloads.find(w => w.email === "worker@city.gov");
  assert.ok(workerRow);
  assert.equal(workerRow.assigned, 1);
  assert.equal(workerRow.completed, 1);
  assert.equal(workerRow.pending, 0);
  assert.equal(workload.body.contractors.find(c => c.name === "Apex Roadworks Crew")?.completed, 1);

  // 6. Reports & analytics (resolved records & response times)
  const reports = await request("/api/v2/government/reports", {headers: {cookie: adminCookie}});
  assert.equal(reports.status, 200);
  assert.equal(reports.body.summary.closed, 1);
  assert.equal(reports.body.resolvedRecords.length, 1);
  assert.equal(reports.body.resolvedRecords[0].reference, ref);

  // 7. Citizen tracking (authenticated & public non-PII reference lookup)
  const citTrack = await request(`/api/v2/citizen/complaints/${ref}`, {headers: {cookie: citCookie}});
  assert.equal(citTrack.status, 200);
  assert.equal(citTrack.body.complaint.is_resolved, true);
  assert.equal(citTrack.body.evidence.length, 2);

  const publicTrack = await request(`/api/track/${ref}`);
  assert.equal(publicTrack.status, 200);
  assert.equal(publicTrack.body.isResolved, true);
  assert.equal(publicTrack.body.status, "CLOSED");
  assert.equal(publicTrack.body.description, undefined);
});
