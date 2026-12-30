import assert from "node:assert/strict";
import test from "node:test";
import { planDirectText } from "./direct-chat-context.ts";
import { directContextLabel } from "./direct-context-label.ts";

const args = { instructions: "saved", memory: "note", outputReserve: 16, window: 200, earlierRowsNotLoaded: true };
const row = (role: string, content: string, kind?: string) => ({ role, content, kind });
test("local planner accounts for UTF-8 and framing and keeps only a contiguous suffix of complete loaded exchanges", () => {
  const history = [row("assistant", "orphan"), row("user","old"), row("assistant","old answer"), row("user","x".repeat(1000)), row("assistant","do not detach"),
    row("user","q"), row("assistant","a"), row("assistant","not a reply","provider_error"), row("user","新!")];
  const p = planDirectText({...args, history});
  assert.equal(p.ok, true);
  if (!p.ok) throw Error("unexpected refusal");
  assert.deepEqual(p.messages.map(m => m.content), ["saved","note","q","a","新!"]);
  assert.equal(p.coverage.estimatedInput, 3+5*4+2+1+1+1+1);
  assert.equal(p.coverage.keptExchanges, 1); assert.equal(p.coverage.omittedExchanges, 2);
  assert.equal(p.coverage.orphanReplies, 1);
  assert.equal(p.coverage.earlierRowsNotLoaded, true);
  assert(!JSON.stringify(p.coverage).includes("saved"));
  const only = [row("user","a")];
  const exact = planDirectText({...args,history:only});
  assert(exact.ok);
  const boundary = exact.coverage.estimatedInput+args.outputReserve;
  assert(planDirectText({...args,history:only, window:boundary}).ok);
  for (const window of [0, Infinity, NaN, -1, 3.5, boundary-1]) {
    const refusal=planDirectText({...args, history:only,window}); assert.equal(refusal.ok,false);
    assert.equal(refusal.coverage.lastRequestBodyBytes,null);
  }
  assert.equal(directContextLabel(undefined), null);
  assert.equal(directContextLabel({...p.coverage,window:"untrusted"}), null);
  assert.match(directContextLabel(p.coverage)!, /earlier rows not loaded/);
});
