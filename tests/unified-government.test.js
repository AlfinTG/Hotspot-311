import test from "node:test";
import assert from "node:assert/strict";
import {normalizeNycRecord, normalizeOperationalRecord, DATASETS} from "../server/unified-government.js";

test("unified adapters preserve source separation and mutable capability", () => {
  const operational = normalizeOperationalRecord({id: "c1", workspace_id: "w1", reference: "CIV-1", category: "Water", description: "Leak", area: "North", status: "SUBMITTED", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", priority: "High", priority_score: 70, sla_due_at: null, sla_warning_at: null});
  const nyc = normalizeNycRecord({key: "311", opened: "2026-01-01T00:00:00Z", closed: null, agency: "DEP", problem: "Noise", borough: "Queens", status: "Open"});
  assert.equal(operational.source, "citizen_operations");
  assert.equal(operational.canManage, true);
  assert.equal(nyc.source, "nyc_open_data");
  assert.equal(nyc.canManage, false);
  assert.equal(nyc.description, null);
  assert.equal(DATASETS.nyc_open_data.readOnly, true);
});
