import assert from "node:assert/strict";
import test from "node:test";
import { isRecordedRun, isRunReview, recordedTotal } from "./run-history-presentation.ts";
import { outcomes, type RunReview } from "./run-history-review.ts";

const from = "2026-01-01T00:00:00.000001Z", through = "2026-01-02T00:00:00.000001Z";
const base = (): RunReview => ({window:"24h",from,through,undated:"2",
  groups:outcomes.map(outcome=>({outcome,total:"0",recent:[]}))});
const run = (i: number) => ({ id:"fc160000-0000-4000-8000-"+String(i).padStart(12,"0"),completedAt:through,outcome:"failed" as const });

test("keeps exact window, zero and counts past the safe-integer boundary", () => {
  const r=base();
  assert.equal(isRunReview(r,"24h"),true); assert.equal(recordedTotal(r),"0");
  r.groups[1]={outcome:"failed",total:"9007199254740993",recent:[1,2,3,4,5].map(run)};
  assert.equal(isRunReview(r,"24h"),true); assert.equal(recordedTotal(r),"9007199254740993");
  assert.equal(isRunReview(r,"7d"),false);
});
test("a malformed, partial or contradictory response is not a zero report", () => {
  const r=base(), failed=r.groups[1];
  for(const change of [null,{...r, groups:[]},{...r,from:through,through:from},{...r,undated:"-1"},
    {...r,through:through.slice(0,-2)+"Z"}, {...r,groups:[r.groups[1], ...r.groups.slice(1)]}])
    assert.equal(isRunReview(change,"24h"),false);
  failed.total="2"; failed.recent=[run(1)]; assert.equal(isRunReview(r,"24h"),false);
  failed.recent.push(run(1)); assert.equal(isRunReview(r,"24h"),false);
  failed.recent[1]=run(2); assert.equal(isRunReview(r,"24h"),true);
  failed.recent[1].completedAt="2026-01-02T00:00:00.000002Z";assert.equal(isRunReview(r,"24h"),false);
  assert.equal(isRecordedRun({...run(1),outcome:"PRIVATE"}),false);
  assert.equal(isRecordedRun({...run(1),id:"not-a-record"}),false);
});
