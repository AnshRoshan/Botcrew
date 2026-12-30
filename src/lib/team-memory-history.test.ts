import assert from "node:assert/strict";
import test from "node:test";
import { teamMemoryHistoryRequest } from "./team-memory-history.ts";

const teamId = "21000000-0000-4000-8000-000000000002";
const recordId = "21000000-0000-4000-8000-000000000003";
const read = (form: string | Record<string,string>) => teamMemoryHistoryRequest(new URLSearchParams(form));
test("memory search and preview use distinct, strict bounded read-only selectors", () => {
  assert.deepEqual(read({ scope: "team-memories", q: " %_ ", beforeId: recordId }).data,
    { scope: "team-memories", q: "%_", beforeId: recordId });
  assert.deepEqual(read({ scope: "team-memories", teamId, recordId }).data, { scope: "team-memories", teamId, recordId });
  for (const form of [
    "scope=workspace&q=term", "scope=team-memories&q=x", "scope=team-memories&q=" + "x".repeat(161),
    "scope=team-memories&q=term&q=other", "scope=team-memories&scope=workspace&q=term",
    "scope=team-memories&q=term&beforeId=foreign", "scope=team-memories&q=term&teamId=" + teamId,
    "scope=team-memories&recordId=" + recordId,
    "scope=team-memories&teamId=" + teamId + "&recordId=" + recordId + "&q=term",
    "scope=team-memories&teamId=" + teamId + "&recordId=" + recordId + "&view=handoff",
  ]) assert.equal(read(form).success, false, form);
});
