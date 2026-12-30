import test from "node:test";
import assert from "node:assert/strict";
import { describeRunVerification, type RecentEvalBasis, type RunEvalBasis } from "./run-verification-evidence.ts";

const run: RunEvalBasis = { id: "run", agentId: "agent", status: "COMPLETED", completedAt: "2026-12-30T00:00:00Z", sample: false };
const pass: RecentEvalBasis = { runId: run.id, agentId: run.agentId, status: "PASS", score: 1 };

test("completion alone and absent or unrelated recent evidence remain unknown", () => {
  assert.equal(describeRunVerification(null, [pass]).kind, "unknown");
  for (const rows of [[], [{ ...pass, runId: null }], [{ ...pass, runId: "elsewhere" }]]) {
    const result = describeRunVerification(run, rows);
    assert.equal(result.kind, "unknown");
    assert.equal(result.label, "Verification unknown");
  }
});

test("a matching committed eval records pass without claiming independent verification", () => {
  const result = describeRunVerification(run, [pass]);
  assert.equal(result.kind, "eval-passed");
  assert.equal(result.label, "Recorded eval passed");
  assert.match(result.detail, /does not establish independent verification/);
});

test("failure, skipped, and error evidence is distinct and never presented as pass", () => {
  const failedRun = { ...run, status: "FAILED" };
  for (const [status, expected] of [["FAIL", "eval-failed"], ["SKIPPED", "eval-skipped"], ["ERROR", "eval-error"]] as const) {
    assert.equal(describeRunVerification(failedRun, [{ ...pass, status, score: 0 }]).kind, expected);
  }
});

test("an ambiguous, mismatched, or unknown eval row never supplies a verdict", () => {
  for (const rows of [
    [pass, pass],
    [pass, { ...pass, score: 0, status: "FAIL" }],
    [{ ...pass, agentId: "other" }],
    [{ ...pass, status: "UNKNOWN" }],
    [{ ...pass, score: 0 }],
  ]) {
    assert.equal(describeRunVerification(run, rows).kind, "unknown");
  }
});

test("sample, unfinished, cancelled, or mismatched run records never show a passing eval", () => {
  for (const recorded of [
    { ...run, sample: true },
    { ...run, completedAt: null },
    { ...run, completedAt: "invalid" },
    { ...run, status: "RUNNING" },
    { ...run, status: "CANCELLED" },
    { ...run, status: "FAILED" },
  ]) {
    assert.equal(describeRunVerification(recorded, [pass]).kind, "unknown");
  }
});

test("a stored failure or skipped/error cannot be inferred from completion status", () => {
  for (const status of ["FAIL", "SKIPPED", "ERROR"]) {
    for (const candidate of [{ ...pass, status, score: 0 }, { ...pass, status, score: 1 }]) {
      assert.equal(describeRunVerification(run, [candidate]).kind, "unknown");
    }
    assert.equal(describeRunVerification({ ...run, status: "FAILED" }, [{ ...pass, status, score: 1 }]).kind, "unknown");
  }
});
