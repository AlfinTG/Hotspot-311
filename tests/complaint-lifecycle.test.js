import assert from "node:assert/strict";
import test from "node:test";
import {COMPLAINT_TRANSITIONS} from "../server/government.js";

test("the operational lifecycle requires assignment, evidence review, and citizen confirmation", () => {
  assert.deepEqual(COMPLAINT_TRANSITIONS.SUBMITTED, ["UNDER_REVIEW"]);
  assert.deepEqual(COMPLAINT_TRANSITIONS.UNDER_REVIEW, []);
  assert.deepEqual(COMPLAINT_TRANSITIONS.ASSIGNED, ["RESOLUTION_SUBMITTED"]);
  assert.deepEqual(COMPLAINT_TRANSITIONS.IN_PROGRESS, []);
  assert.deepEqual(COMPLAINT_TRANSITIONS.RESOLUTION_SUBMITTED, ["RESOLVED_AWAITING_CONFIRMATION"]);
  assert.deepEqual(COMPLAINT_TRANSITIONS.RESOLVED_AWAITING_CONFIRMATION, ["REOPENED"]);
  assert.deepEqual(COMPLAINT_TRANSITIONS.CLOSED, []);
});
