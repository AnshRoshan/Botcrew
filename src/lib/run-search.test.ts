import assert from "node:assert/strict";
import test from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { readRunSearch, runSearchRequest } from "./run-search.ts";

const workspace = "21000000-0000-4000-8000-000000000001";
const agentId = "21000000-0000-4000-8000-000000000002";
const recordId = "21000000-0000-4000-8000-000000000003";
const read = (form: string | Record<string,string>) => runSearchRequest(new URLSearchParams(form));
test("run search and exact preview reject mixed selectors, duplicates, unbounded terms and invalid cursors", () => {
  assert.deepEqual(read({ scope: "runs", q: " %_ ", beforeId: recordId }).data,
    { scope: "runs", q: "%_", beforeId: recordId });
  assert.deepEqual(read({ scope: "runs", agentId, recordId }).data, { scope: "runs", agentId, recordId });
  for (const form of [
    "scope=runs&q=x", "scope=runs&q=" + "x".repeat(161), "scope=runs&q=term&q=other", "scope=runs&scope=workspace&q=term",
    "scope=runs&q=term&beforeId=foreign", "scope=runs&q=term&agentId=" + agentId, "scope=runs&recordId=" + recordId,
    "scope=runs&agentId=" + agentId + "&recordId=" + recordId + "&q=term",
    "scope=runs&agentId=" + agentId + "&recordId=" + recordId + "&view=steps",
  ]) assert.equal(read(form).success, false, form);
});

const hit = { id: recordId, agentId, title: "Fixture run", status: "RUNNING", startedAt: "2035-01-02T00:00:00Z", truncated: false };
const dialect = new PgDialect();
test("run discovery is bounded literal title/status search, excludes non-hits and 65th lookahead, and returns only metadata", async () => {
  const matches = Array.from({length: 65}, (_,i) => ({
    ...hit, id: String(i), matched: i===0 || i===64, summary: "do not return", arbitrary: "do not return",
  }));
  const reply = await readRunSearch({ async execute(q: SQL) {
    const { sql, params } = dialect.sqlToQuery(q);
    assert.match(sql, /where r.workspace_id=\$/);
    assert.match(sql, /a.workspace_id=r.workspace_id and a.deleted_at is null/);
    assert.match(sql, /select r.started_at,r.id[\s\S]*where r.workspace_id=/);
    assert.match(sql, /strpos\(lower\(title\),lower\(/);
    assert.match(sql, /strpos\(lower\(status\),lower\(/);
    assert.doesNotMatch(sql, /summary|run_steps|prompts|idempotency|tool_call|like /i);
    assert.ok(params.includes(65)); assert.ok(params.includes(512)); assert.ok(params.includes("%_"));
    assert.ok(params.includes(recordId)); assert.ok(params.includes(workspace));
    return { rows: matches };
  } }, workspace, { scope: "runs", q: "%_", beforeId: recordId });
  assert.deepEqual(reply, { scope: "runs", matches: [{...hit,id:"0"}], scanned:64, next:"63" });
});

test("exact reread fences both record and seat and never returns arbitrary data", async () => {
  const request = { scope:"runs" as const, agentId, recordId };
  const reply = await readRunSearch({ async execute(q: SQL) {
    const { sql, params } = dialect.sqlToQuery(q);
    assert.match(sql.replace(/\s+/g," "),/r.workspace_id=\$.+and r.agent_id=\$.+and r.id=\$.+ limit 1/);
    assert.ok(params.includes(workspace)); assert.ok(params.includes(agentId)); assert.ok(params.includes(recordId));
    assert.doesNotMatch(sql,/summary|run_steps|metadata|idempotency|tool_call/i);
    return { rows:[{...hit,status:"COMPLETED",summary:"not returned"}] };
  } },workspace, request);
  assert.deepEqual(reply,{scope:"runs",record:{...hit,status:"COMPLETED"}});
  assert.deepEqual(await readRunSearch({execute:async()=>({rows:[]})},workspace,request),{scope:"runs",record:null});
});
