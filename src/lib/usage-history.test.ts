import assert from "node:assert/strict";
import test from "node:test";
import { usageRange, usageReport, type UsageRow } from "./usage-history.ts";

const now = new Date("2024-03-01T23:59:59.999Z");
const range = (s: string) => usageRange(new URLSearchParams(s), now);
test("default is the last 30 UTC dates; explicit inclusive periods span at most 31 dates", () => {
  assert.deepEqual(range(""), { from: "2024-02-01", through: "2024-03-01" });
  assert.deepEqual(range("from=2024-01-31&through=2024-03-01"), { from: "2024-01-31", through: "2024-03-01" });
  assert.ok(range("from=2024-02-29&through=2024-02-29"));
  for (const bad of ["from=2024-02-01","through=2024-03-01","from=2024-01-30&through=2024-03-01",
    "from=2024-03-01&through=2024-02-29","from=2024-03-01&through=2024-03-02",
    "from=2023-02-29&through=2023-03-02","from=2024-02-31&through=2024-03-01",
    "from=2024-2-1&through=2024-03-01","from=&through=", "from=2024-02-01&from=2024-02-02&through=2024-03-01"]) {
    assert.equal(range(bad), null, bad);
  }
});
test("observed zero is distinct from absent and mixed token evidence survives aggregation", () => {
  const period = range("")!, empty = usageReport(period, []);
  assert.deepEqual(empty.rows, []); assert.equal(empty.totals, null);
  const zero: UsageRow = { day:"2024-02-01", provider:"fixture", calls:1, inputTokens:0, outputTokens:0, estimated:false };
  assert.deepEqual(usageReport(period, [zero]).totals, { calls:1, inputTokens:0, outputTokens:0, tokenEvidence:"provider-reported" });
  const report = usageReport(period, [zero, { ...zero, calls:2, inputTokens:100, outputTokens:25, estimated:true }]);
  assert.equal(report.rows[0].tokenEvidence, "provider-reported");
  assert.equal(report.rows[1].tokenEvidence, "includes-estimates");
  assert.deepEqual(report.totals, { calls:3,inputTokens:100,outputTokens:25,tokenEvidence:"includes-estimates" });
});
