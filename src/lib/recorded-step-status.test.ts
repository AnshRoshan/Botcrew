import test from "node:test";
import assert from "node:assert/strict";
import { recordedStepStatus } from "./recorded-step-status.ts";

test("step dispositions are explicit, not successful checkmarks", () => {
  for (const [status, label] of [
    ["COMPLETED", "completed"], ["FAILED", "failed"], ["CANCELLED", "cancelled"], ["TIMED_OUT", "timed out"],
    ["SKIPPED", "skipped"], ["RUNNING", "running"], ["WAITING_FOR_TOOL", "waiting for tool"],
    ["QUEUED", "queued"], ["PENDING", "pending"],
  ]) {
    assert.equal(recordedStepStatus(status, false), "Recorded: " + label);
    assert.equal(recordedStepStatus(status, true), "Sample record");
  }
});

test("missing and unknown dispositions never imply a successful step or echo arbitrary labels", () => {
  for (const value of [null, undefined, 1, {}, "", "success", "unknown metadata", "completed", "__proto__", "constructor"]) {
    assert.equal(recordedStepStatus(value, false), "Recorded status unavailable");
    assert.equal(recordedStepStatus(value, true), "Sample record");
  }
});
