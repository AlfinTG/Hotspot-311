// Creates an isolated hackathon workspace using deployment-only passwords.
import "./env.js";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import {closePool, query, withClient} from "./db.js";

const citizenPassword = String(process.env.DEMO_CITIZEN_PASSWORD || "");
const officerPassword = String(process.env.DEMO_OFFICER_PASSWORD || "");
const workspaceSlug = String(process.env.DEMO_WORKSPACE_SLUG || "hackathon-demo").trim().toLowerCase();
const citizenEmail = String(process.env.DEMO_CITIZEN_EMAIL || "demo.citizen@hotspot.local").trim().toLowerCase();
const officerEmail = String(process.env.DEMO_OFFICER_EMAIL || "demo.officer@hotspot.local").trim().toLowerCase();

if (citizenPassword.length < 12 || officerPassword.length < 12 || !workspaceSlug) {
  console.error("Set DEMO_CITIZEN_PASSWORD and DEMO_OFFICER_PASSWORD to 12+ characters before seeding demo access.");
  process.exitCode = 1;
} else {
  try {
    await withClient(async client => {
      await client.query("insert into workspaces (id, slug, name, is_demo) values ($1,$2,'Hackathon demonstration',true) on conflict (slug) do nothing", [crypto.randomUUID(), workspaceSlug]);
      const workspace = await client.query("select id from workspaces where slug = $1 and is_demo = true", [workspaceSlug]);
      if (!workspace.rowCount) throw new Error("Demo workspace is not available.");
      const workspaceId = workspace.rows[0].id;
      await client.query("insert into departments (id, code, name) values ($1,'DEMO-OPS','Demo Operations') on conflict (code) do nothing", [crypto.randomUUID()]);
      await client.query("insert into jurisdictions (id, name, kind) values ($1,'Demo District','demo') on conflict (name, kind) do nothing", [crypto.randomUUID()]);
      const department = await client.query("select id from departments where code = 'DEMO-OPS'");
      const jurisdiction = await client.query("select id from jurisdictions where name = 'Demo District' and kind = 'demo'");
      const ensureUser = async (email, password, role) => {
        const hash = await bcrypt.hash(password, 12);
        await client.query("insert into users (id, email, password_hash, role, email_verified_at, workspace_id) values ($1,$2,$3,$4,now(),$5) on conflict (email) do nothing", [crypto.randomUUID(), email, hash, role, workspaceId]);
        const found = await client.query("select id, workspace_id, role from users where email = $1", [email]);
        if (!found.rowCount || found.rows[0].workspace_id !== workspaceId || found.rows[0].role !== role) throw new Error("Demo email is already assigned outside this demo workspace.");
        return found.rows[0].id;
      };
      const citizenId = await ensureUser(citizenEmail, citizenPassword, "CITIZEN");
      const officerId = await ensureUser(officerEmail, officerPassword, "OFFICER");
      await client.query("insert into officer_profiles (user_id, department_id) values ($1,$2) on conflict (user_id) do nothing", [officerId, department.rows[0].id]);
      await client.query("insert into officer_jurisdictions (officer_id, jurisdiction_id) values ($1,$2) on conflict do nothing", [officerId, jurisdiction.rows[0].id]);

      // Sample records are deliberately reference-stable and insert-only, making this
      // command safe to re-run without replacing local or production information.
      const samples = [
        {reference: "DEMO-311-001", category: "Roads & lighting", area: "Demo District · Market Road", priority: "High", status: "SUBMITTED", age: 0, description: "A deep pothole beside the market crossing is forcing vehicles into the pedestrian lane."},
        {reference: "DEMO-311-002", category: "Waste management", area: "Demo District · Riverside Park", priority: "Medium", status: "UNDER_REVIEW", age: 1, description: "The public bin near the playground has not been cleared and is overflowing."},
        {reference: "DEMO-311-003", category: "Water & sewer", area: "Demo District · Station Lane", priority: "High", status: "ASSIGNED", age: 2, description: "Water is pooling around a damaged drain cover after each rainfall."},
        {reference: "DEMO-311-004", category: "Roads & lighting", area: "Demo District · Library Square", priority: "High", status: "ASSIGNED", age: 3, description: "Three streetlights are out on the pedestrian route to the library."},
        {reference: "DEMO-311-005", category: "Housing & heating", area: "Demo District · Cedar Court", priority: "Medium", status: "RESOLVED", age: 5, description: "The shared building entrance has had no lighting for several evenings."},
        {reference: "DEMO-311-006", category: "Noise & enforcement", area: "Demo District · Harbour Walk", priority: "Low", status: "CLOSED", age: 7, description: "Repeated late-night construction noise was reported near the residential walkway."},
      ];
      const stages = ["SUBMITTED", "UNDER_REVIEW", "ASSIGNED", "RESOLUTION_SUBMITTED", "RESOLVED", "CLOSED"];
      const messages = {
        SUBMITTED: "Your report has been received by Hotspot 311.",
        UNDER_REVIEW: "The city team is reviewing the report and confirming the location.",
        ASSIGNED: "The report has been assigned to the Demo Operations team.",
        RESOLUTION_SUBMITTED: "Resolution evidence is waiting for administrative verification.",
        RESOLVED: "Work has been completed and the issue is marked resolved.",
        CLOSED: "The report has been closed after completion and verification.",
      };
      const transparentPixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL0eAAAAABJRU5ErkJggg==", "base64");
      for (const sample of samples) {
        const inserted = await client.query(
          "insert into complaints (id, reference, citizen_id, workspace_id, category, description, area, latitude, longitude, status, priority, triage_reason, due_at, department_id, jurisdiction_id, created_at, updated_at) " +
          "values ($1,$2,$3,$4,$5,$6,$7,40.7128,-74.0060,$8,$9,$10,now() + interval '3 days',$11,$12,now() - ($13::int * interval '1 day'),now()) " +
          "on conflict (reference) do nothing returning id",
          [crypto.randomUUID(), sample.reference, citizenId, workspaceId, sample.category, sample.description, sample.area, sample.status, sample.priority, `Demo triage: ${sample.priority} priority civic issue.`, department.rows[0].id, jurisdiction.rows[0].id, sample.age],
        );
        if (!inserted.rowCount) continue;
        const complaintId = inserted.rows[0].id;
        const lastStage = stages.indexOf(sample.status);
        for (let stageIndex = 0; stageIndex <= lastStage; stageIndex += 1) {
          const newStatus = stages[stageIndex];
          const oldStatus = stageIndex ? stages[stageIndex - 1] : null;
          const actorId = stageIndex ? officerId : citizenId;
          await client.query(
            "insert into complaint_status_history (id, complaint_id, old_status, new_status, public_message, internal_note, actor_id, created_at) values ($1,$2,$3,$4,$5,$6,$7,now() - (($8::int - $9::int) * interval '6 hours'))",
            [crypto.randomUUID(), complaintId, oldStatus, newStatus, messages[newStatus], newStatus === "UNDER_REVIEW" ? "Demo workflow review" : null, actorId, sample.age, stageIndex],
          );
          if (stageIndex) await client.query(
            "insert into notifications (id, user_id, complaint_id, kind, body) values ($1,$2,$3,'status',$4)",
            [crypto.randomUUID(), citizenId, complaintId, messages[newStatus]],
          );
        }
        if (lastStage >= stages.indexOf("ASSIGNED")) {
          await client.query("insert into complaint_assignments (id, complaint_id, officer_id, department_id, jurisdiction_id, assigned_by) values ($1,$2,$3,$4,$5,$3)", [crypto.randomUUID(), complaintId, officerId, department.rows[0].id, jurisdiction.rows[0].id]);
        }
        if (lastStage >= stages.indexOf("RESOLVED")) {
          await client.query(
            "insert into complaint_evidence (id, complaint_id, uploader_id, mime_type, bytes, byte_size, sha256, kind, visibility) values ($1,$2,$3,'image/png',$4,$5,$6,'resolution','citizen_visible')",
            [crypto.randomUUID(), complaintId, officerId, transparentPixel, transparentPixel.length, crypto.createHash("sha256").update(transparentPixel).digest("hex")],
          );
        }
      }
    });
    console.log("Demo workspace seeded. Share credentials only through the event's approved private channel.");
  } catch (error) {
    console.error("Could not seed the isolated demo workspace:", error.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
