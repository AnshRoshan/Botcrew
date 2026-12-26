import assert from "node:assert/strict";
import test from "node:test";
import { workspaceHistoryRequest } from "./workspace-history.ts";

test("workspace discovery is an explicit, bounded form, never an implicit fallback", () => {
  for (const form of ["q=term","scope=team&q=term","scope=workspace&q=x","scope=workspace&q="+"q".repeat(161),
    "scope=workspace&q=term&recordId=1","scope=workspace&q=term&view=handoff","scope=workspace&q=term&subjectId=1",
    "scope=workspace&q=term&beforeId=foreign","scope=workspace&q=term&q=other","scope=workspace&scope=other&q=term"])
    assert.equal(workspaceHistoryRequest(new URLSearchParams(form)).success, false, form);
  assert.deepEqual(workspaceHistoryRequest(new URLSearchParams({ scope:"workspace", q:" %_ " })).data,
    { scope:"workspace", q:"%_" });
});
